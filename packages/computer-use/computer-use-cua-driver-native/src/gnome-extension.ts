/**
 * The Hack Dev Code GNOME Shell extension: exact, prompt-free desktop control on GNOME.
 *
 * GNOME on Wayland keeps native windows private, rejects absolute pointer positions from a portal session without a
 * screen cast, and asks before simulated input and screenshots. Code inside the shell has none of these limits, so a
 * small extension lists and moves every window, moves the real pointer to exact points, presses keys and captures the
 * screen or one window, and answers over the session bus.
 *
 * Every call carries a token the extension writes to a file only the person can read, so a sandboxed app that reaches
 * the session bus cannot use it. The extension is off while the screen is locked.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/gnome-extension
 */

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Extension id, which is also its folder name. */
export const GNOME_EXTENSION_UUID = 'desktop-control@hackdevcode.github.io'

/** Raised with every change to {@link GNOME_EXTENSION_SOURCE}, so an installed older copy is replaced. */
export const GNOME_EXTENSION_VERSION = 2

/** The object path and interface the extension answers on, at the bus name `org.gnome.Shell`. */
export const GNOME_EXTENSION_PATH = '/org/hackdevcode/Desktop'
export const GNOME_EXTENSION_INTERFACE = 'org.hackdevcode.Desktop'

/** The extension's metadata.json. */
export const GNOME_EXTENSION_METADATA = `${JSON.stringify({
  'uuid': GNOME_EXTENSION_UUID,
  'name': 'Hack Dev Code desktop control',
  'description': 'Lets Hack Dev Code list windows, move the pointer, press keys and capture the screen without permission prompts.',
  'version': GNOME_EXTENSION_VERSION,
  'shell-version': ['45', '46', '47', '48', '49', '50', '51', '52'],
  'url': 'https://github.com/raghubirmahato/Hack-Dev-Code',
}, undefined, 2)}\n`

/** The extension's extension.js. It uses no template literals, so it can live in this one. */
export const GNOME_EXTENSION_SOURCE = String.raw`// Installed by Hack Dev Code; edits are overwritten when the app updates it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const IFACE = '<node><interface name="org.hackdevcode.Desktop">'
  + '<method name="Call"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method>'
  + '</interface></node>';
const BUTTONS = {left: Clutter.BUTTON_PRIMARY, right: Clutter.BUTTON_SECONDARY, middle: Clutter.BUTTON_MIDDLE};
const KEYS = {ctrl: 'Control_L', shift: 'Shift_L', alt: 'Alt_L', super: 'Super_L', Prior: 'Page_Up', Next: 'Page_Down'};
const TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];

const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));

export default class HackDevDesktop extends Extension {
  enable() {
    this._token = GLib.uuid_string_random();
    this._tokenPath = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'hackdev-desktop-token']);
    Gio.File.new_for_path(this._tokenPath).replace_contents(new TextEncoder().encode(this._token), null, false,
      Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    const seat = Clutter.get_default_backend ? Clutter.get_default_backend().get_default_seat() : global.stage.context.get_backend().get_default_seat();
    this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    this._heldKeys = new Set();
    this._heldButtons = new Set();
    this._queue = Promise.resolve();
    this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
    this._dbus.export(Gio.DBus.session, '/org/hackdevcode/Desktop');
  }

  disable() {
    this._dbus?.unexport();
    this._dbus = null;
    // A held key or button would stay down for the whole desktop.
    for (const key of this._heldKeys ?? []) this._keyboard.notify_keyval(this._now(), key, Clutter.KeyState.RELEASED);
    for (const button of this._heldButtons ?? []) this._pointer.notify_button(this._now(), button, Clutter.ButtonState.RELEASED);
    this._pointer = null;
    this._keyboard = null;
    this._token = null;
    try { Gio.File.new_for_path(this._tokenPath).delete(null); } catch (_missing) { /* already gone */ }
  }

  // One entry point: token, method name, JSON arguments; the reply is JSON {ok} or {error}. Calls run one at a time.
  CallAsync([token, method, args], invocation) {
    const reply = value => invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(value)]));
    if (!this._token || token !== this._token) { reply({error: 'wrong token'}); return; }
    const handler = this['do_' + method];
    if (!handler) { reply({error: 'unknown method ' + method}); return; }
    this._queue = this._queue.then(() => handler.call(this, JSON.parse(args)))
      .then(value => reply({ok: value === undefined ? null : value}), error => reply({error: String(error?.message ?? error)}));
  }

  _now() { return GLib.get_monotonic_time(); }

  _windows() { return global.get_window_actors().map(actor => actor.meta_window).filter(win => win && TYPES.includes(win.get_window_type()) && win.get_frame_rect().width > 0); }

  _window(id) {
    const win = this._windows().find(candidate => candidate.get_id() === id);
    if (!win) throw new Error('no window with handle ' + id);
    return win;
  }

  do_ping() { return {version: this.metadata.version, shell: global.session_mode}; }

  do_list() {
    const focus = global.display.focus_window;
    return this._windows().map((win, stack) => {
      const frame = win.get_frame_rect();
      const buffer = win.get_buffer_rect();
      return {id: win.get_id(), pid: win.get_pid(), wm_class: win.get_wm_class() ?? '', title: win.get_title() ?? '',
        x: frame.x, y: frame.y, width: frame.width, height: frame.height, bufferX: buffer.x, bufferY: buffer.y,
        focus: win === focus, minimized: win.minimized, stack, wayland: win.get_client_type() === Meta.WindowClientType.WAYLAND,
        workspace: win.get_workspace()?.index() ?? 0, visible: win.showing_on_its_workspace() && win.located_on_workspace(global.workspace_manager.get_active_workspace())};
    });
  }

  do_monitors() {
    return Main.layoutManager.monitors.map((monitor, index) => ({name: 'monitor ' + (index + 1), primary: index === Main.layoutManager.primaryIndex,
      x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height}));
  }

  // The window that would receive a click at a point, or 0 for the shell itself and the bare desktop.
  do_windowAt({x, y}) {
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    while (actor && !actor.meta_window) actor = actor.get_parent();
    return actor?.meta_window?.get_id() ?? 0;
  }

  async do_act({id, action}) {
    const win = this._window(id);
    const time = global.get_current_time();
    if (action === 'focus' || action === 'restore') {
      if (Main.overview.visible) Main.overview.hide();
      if (action === 'restore' && !win.minimized) this._unmaximize(win);
      if (win.minimized) win.unminimize();
      win.get_workspace()?.activate_with_focus(win, time);
      Main.activateWindow(win);
    } else if (action === 'minimize') win.minimize();
    else if (action === 'maximize') { if (win.set_maximize_flags) win.maximize(); else win.maximize(Meta.MaximizeFlags.BOTH); }
    else if (action === 'close') win.delete(time);
    else throw new Error('unknown action ' + action);
    await sleep(60);
  }

  _unmaximize(win) { if (win.set_unmaximize_flags) win.unmaximize(); else win.unmaximize(Meta.MaximizeFlags.BOTH); }

  async do_place({id, x, y, width, height}) {
    const win = this._window(id);
    this._unmaximize(win);
    // A window leaving the maximized state answers with its old size a moment later and undoes the move: ask again until it holds.
    for (let tries = 0; tries < 8; tries++) {
      const frame = win.get_frame_rect();
      if (frame.x === x && frame.y === y && frame.width === width && frame.height === height && tries > 1) break;
      win.move_resize_frame(true, x, y, width, height);
      await sleep(80);
    }
  }

  async _move(x, y) {
    // The shell applies the motion on its next frame; a press sent before that would land on the old point. The first
    // motion of a new virtual device moves one axis only, so it is sent again until the pointer is there.
    for (let tries = 0; tries < 30; tries++) {
      if (tries % 3 === 0) this._pointer.notify_absolute_motion(this._now(), x, y);
      await sleep(8);
      const [px, py] = global.get_pointer();
      if (Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1) return;
    }
    const [px, py] = global.get_pointer();
    throw new Error('the pointer is at (' + Math.round(px) + ', ' + Math.round(py) + ') instead of (' + x + ', ' + y + '); the point may be outside every display');
  }

  _button(name, down) {
    const button = BUTTONS[name];
    if (button === undefined) throw new Error('unknown button ' + name);
    this._pointer.notify_button(this._now(), button, down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    if (down) this._heldButtons.add(button); else this._heldButtons.delete(button);
  }

  _keyval(name) {
    if ([...name].length === 1) return Clutter.unicode_to_keysym(name.codePointAt(0));
    const keyval = Clutter['KEY_' + (KEYS[name] ?? name).replace(/^XF86/, '')];
    if (keyval === undefined) throw new Error('unknown key ' + name);
    return keyval;
  }

  _key(keyval, down) {
    this._keyboard.notify_keyval(this._now(), keyval, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    if (down) this._heldKeys.add(keyval); else this._heldKeys.delete(keyval);
  }

  async do_pointer({x, y, button, count, hold}) {
    await this._move(x, y);
    if (button === 'none') return;
    const held = (hold ?? []).map(name => this._keyval(name));
    try {
      for (const key of held) this._key(key, true);
      for (let i = 0; i < count; i++) {
        this._button(button, true);
        await sleep(20);
        this._button(button, false);
        await sleep(40);
      }
    } finally { for (const key of held.reverse()) this._key(key, false); }
  }

  async do_button({x, y, button, down}) {
    if (x !== undefined && y !== undefined) await this._move(x, y);
    this._button(button, down);
    await sleep(20);
  }

  async do_drag({fromX, fromY, toX, toY, button}) {
    await this._move(fromX, fromY);
    this._button(button, true);
    try {
      await sleep(80);
      const steps = Math.max(8, Math.min(40, Math.round(Math.hypot(toX - fromX, toY - fromY) / 20)));
      for (let i = 1; i <= steps; i++) {
        this._pointer.notify_absolute_motion(this._now(), fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps);
        await sleep(12);
      }
      await sleep(80);
    } finally { this._button(button, false); }
    await sleep(40);
  }

  async do_scroll({x, y, clicks, horizontal}) {
    await this._move(x, y);
    const up = clicks > 0;
    const direction = horizontal ? (up ? Clutter.ScrollDirection.RIGHT : Clutter.ScrollDirection.LEFT) : (up ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN);
    for (let i = 0; i < Math.abs(clicks); i++) {
      this._pointer.notify_discrete_scroll(this._now(), direction, Clutter.ScrollSource.WHEEL);
      await sleep(12);
    }
  }

  async do_keys({chords}) {
    for (const chord of chords) {
      const keys = chord.map(name => this._keyval(name));
      const pressed = [];
      try { for (const key of keys) { this._key(key, true); pressed.push(key); await sleep(6); } }
      finally { for (const key of pressed.reverse()) this._key(key, false); }
      await sleep(12);
    }
  }

  do_hold({chord, down}) {
    const keys = chord.map(name => this._keyval(name));
    for (const key of down ? keys : keys.reverse()) this._key(key, down);
  }

  async do_type({text, paste}) {
    // Keys exist only for what the keyboard layout holds; anything else, and long text, goes through the clipboard.
    if (!paste && /^[\x20-\x7e\n\t]*$/.test(text)) {
      for (const char of text) {
        const key = char === '\n' ? Clutter.KEY_Return : char === '\t' ? Clutter.KEY_Tab : this._keyval(char);
        this._key(key, true);
        this._key(key, false);
        await sleep(6);
      }
      return;
    }
    const clipboard = St.Clipboard.get_default();
    // A copied picture or copied files come back as they were, not as text.
    const types = clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
    const kept = types.find(type => type === 'image/png') ?? types.find(type => /^(image\/|x-special\/gnome-copied-files|text\/uri-list)/.test(type));
    const content = kept === undefined ? null : await new Promise(resolve => clipboard.get_content(St.ClipboardType.CLIPBOARD, kept, (_clipboard, bytes) => resolve(bytes)));
    const before = await new Promise(resolve => clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, value) => resolve(value)));
    clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    await sleep(80);
    const cls = (global.display.focus_window?.get_wm_class() ?? '').toLowerCase();
    // Terminals take ctrl+shift+v; ctrl+v there inserts a control character.
    const terminal = /terminal|console|ptyxis|konsole|kitty|alacritty|foot|xterm|tilix|terminator/.test(cls);
    await this.do_keys({chords: [terminal ? ['ctrl', 'shift', 'v'] : ['ctrl', 'v']]});
    await sleep(500);
    if (content !== null) clipboard.set_content(St.ClipboardType.CLIPBOARD, kept, content);
    else if (before !== null) clipboard.set_text(St.ClipboardType.CLIPBOARD, before);
  }

  async do_capture({path, x, y, width, height}) {
    const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
    try {
      const shot = new Shell.Screenshot();
      await new Promise((resolve, reject) => shot.screenshot_area(x, y, width, height, stream, (source, result) => {
        try { source.screenshot_area_finish(result); resolve(); } catch (error) { reject(error); }
      }));
    } finally { stream.close(null); }
  }

  // One window as it draws itself, even behind others.
  async do_captureWindow({id, path}) {
    const win = this._window(id);
    const actor = win.get_compositor_private();
    const content = actor.paint_to_content(null);
    if (!content) throw new Error('the window draws nothing');
    const frame = win.get_frame_rect();
    const buffer = win.get_buffer_rect();
    const texture = content.get_texture();
    const scale = texture.get_width() / Math.max(1, buffer.width);
    const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
    try {
      await new Promise((resolve, reject) => Shell.Screenshot.composite_to_stream(texture,
        Math.max(0, Math.round((frame.x - buffer.x) * scale)), Math.max(0, Math.round((frame.y - buffer.y) * scale)),
        Math.round(frame.width * scale), Math.round(frame.height * scale), 1, null, 0, 0, 1, stream, (_source, result) => {
          try { Shell.Screenshot.composite_to_stream_finish(result); resolve(); } catch (error) { reject(error); }
        }));
    } finally { stream.close(null); }
  }
}
`

/** Runs a program and returns its output; replaceable in tests. */
export type ExtensionRunner = (file: string, args: readonly string[]) => Promise<string>

const runFile: ExtensionRunner = (file, args) => new Promise((resolve, reject) => {
  execFile(file, [...args], { timeout: 10_000 }, (error, stdout) => {
    if (error === null) resolve(stdout)
    else reject(new Error(error.message, { cause: error }))
  })
})

/**
 * Add an extension to the list GNOME keeps in `org.gnome.shell enabled-extensions`.
 * @param list - the setting as gsettings prints it, such as `['a@b']` or `@as []`.
 * @param uuid - extension id.
 * @returns the new value, or undefined when it is already listed.
 */
export function withExtensionEnabled(list: string, uuid: string): string | undefined {
  const ids = [...list.matchAll(/'([^']*)'/gu)].map(match => match[1] ?? '')
  if (ids.includes(uuid)) return undefined
  return `[${[...ids, uuid].map(id => `'${id}'`).join(', ')}]`
}

/** What installing the extension did: nothing to do, or installed and loaded at the next login. */
export type ExtensionOutcome = 'current' | 'installed' | 'not-gnome' | 'unavailable'

/** Options for {@link installGnomeExtension}. */
export interface ExtensionInstallOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly run?: ExtensionRunner
  /** Per-user data directory; defaults to `$XDG_DATA_HOME` or `~/.local/share`. */
  readonly dataHome?: string
}

/**
 * Install or update the extension for the current person and switch it on. GNOME loads a new extension only when the
 * shell starts, so after an install it works from the next login.
 * @param options - environment, data directory and program runner.
 * @returns what was done.
 */
export async function installGnomeExtension(options: ExtensionInstallOptions = {}): Promise<ExtensionOutcome> {
  const env = options.env ?? process.env
  const run = options.run ?? runFile
  if (!(env['XDG_CURRENT_DESKTOP'] ?? '').toLowerCase().includes('gnome')) return 'not-gnome'
  const configured = env['XDG_DATA_HOME'] ?? ''
  const dataHome = options.dataHome ?? (configured.length > 0 ? configured : join(homedir(), '.local', 'share'))
  const folder = join(dataHome, 'gnome-shell', 'extensions', GNOME_EXTENSION_UUID)
  const files = { 'metadata.json': GNOME_EXTENSION_METADATA, 'extension.js': GNOME_EXTENSION_SOURCE }
  let changed = false
  for (const [name, content] of Object.entries(files)) {
    if (await readFile(join(folder, name), 'utf8').catch(() => undefined) === content) continue
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, name), content)
    changed = true
  }
  const listed = await run('gsettings', ['get', 'org.gnome.shell', 'enabled-extensions']).catch(() => undefined)
  if (listed === undefined) return 'unavailable'
  // A copy the person switched off stays off: only a first install enables it.
  const enabled = changed ? withExtensionEnabled(listed, GNOME_EXTENSION_UUID) : undefined
  if (enabled !== undefined) await run('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions', enabled])
  return changed ? 'installed' : 'current'
}
