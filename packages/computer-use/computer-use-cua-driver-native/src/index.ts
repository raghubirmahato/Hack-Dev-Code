/**
 * Computer use through the in-process Cua Driver native SDK and its own tools.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native
 */

import { join } from 'node:path'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { ensureLinuxDesktopPermissions } from './linux-permissions.ts'
import type { Context } from '@hackdevcode/cordis'
import Schema from '@hackdevcode/schemastery'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ComputerUseProviderName } from '@hackdevcode/dsh-computer-use/types'
import type {} from '@hackdevcode/dsh-agent'
import { extractTextContent } from '@hackdevcode/dsh-llm/message'
import { createMcpToolDefinition } from '@hackdevcode/dsh-mcp-client'
import { z } from 'zod'
import type { CuaDriver as NativeDriver } from '@trycua/cua-driver'
import { DISPLAY_GUIDANCE, displayBackend, registerDisplayTools, runCommand } from './displays.ts'
import { SnapshotWindows, withSnapshotDefaults, withSnapshotIdentity } from './snapshot.ts'
import type {} from '@hackdevcode/dsh-computer-use'
// Type-only: App control's service, resolved through `ctx.get` because not every product has it.
import type {} from '@hackdevcode/dsh-mcp-directory'
import type { BlockedApp } from './blocked-apps.ts'
import type {} from '@hackdevcode/dsh-system-prompt'
import type {} from '@hackdevcode/dsh-tools'
import { CuaDriverError } from './error.ts'
import { observeToolActions } from './events.ts'
import { adoptDesktopSession, waitForDesktopSession } from './session-env.ts'

export { CuaDriverError, type CuaDriverErrorCode } from './error.ts'
export type { CuaActionEvent, CuaActionTarget } from './events.ts'
export {
  WaylandPortalInput,
  createFileRestoreTokenStore,
  detectXkbLayout,
  evdevCodesForXkbLayout,
  resolveX11Keysym,
  xkbKeyStrokeForChar,
  type PortalBus,
  type PortalRestoreTokenStore,
  type XkbLayoutInfo,
  type XkbKeyStroke,
} from './wayland-portal.ts'

/** Cordis plugin identity for the native Cua Driver provider. */
export const name = 'computer-use-cua-driver-native'

/** Services required before the native runtime can publish tools. */
export const inject = ['computerUse', 'tools', 'systemPrompt']

/** Which part of the driver catalog the model sees. */
export interface Config {
  /**
   * `essential` (default) leaves out tools agents rarely need (trajectory recording and replay, the agent cursor
   * overlay, driver configuration and session bookkeeping, ffmpeg installation), which keeps every request smaller;
   * `all` exposes the whole catalog.
   */
  toolset?: 'essential' | 'all'
  /**
   * Keep the desktop tools out of every request until the agent loads them: the `desktop` group holds the
   * whole-desktop tools and the clipboard, `desktop-more` the rest of the driver catalog. Defaults to true.
   */
  onDemand?: boolean
  /**
   * Windows: how real input reaches windows of apps that run as administrator. `ask` (default) starts an
   * administrator helper the first time it is needed, which shows Windows' UAC prompt for the person to approve;
   * `off` refuses such input with an explanation.
   */
  elevation?: 'ask' | 'off'
  /**
   * Linux on Wayland: when Hack Dev Code starts, ask once for the password (in the system's own dialog) to set up input
   * through ydotool, which GNOME does not ask permission for, and allow screenshots. Defaults to true; never done by an
   * unattended (daemon) Host. A cancelled dialog is not shown again for seven days.
   */
  linuxPermissionSetup?: boolean
}

/** The native provider uses the installed SDK's same-process defaults. */
export const Config: Schema<Config> = Schema.object({
  toolset: Schema.union(['essential', 'all'] as const).default('essential'),
  onDemand: Schema.boolean().default(true),
  elevation: Schema.union(['ask', 'off'] as const).default('ask'),
  linuxPermissionSetup: Schema.boolean().default(true),
})

/** The on-demand group holding the desktop tools. */
export const DESKTOP_GROUP = {
  name: 'desktop',
  description: 'operate the whole desktop: list, launch, focus, arrange and close apps and windows; read windows and their controls; click, drag, scroll, type and press shortcuts with background or real input (Start menu, taskbar, shell and every app); open files, URLs and settings; use the clipboard; and see and act on every connected display.',
}

/** The second on-demand group: driver tools most desktop work does without, kept out of requests until needed. */
export const DESKTOP_MORE_GROUP = {
  name: 'desktop-more',
  description: 'rarely needed desktop tools; load only when the desktop group cannot do the job: background clicks, typing, key presses, hotkeys, scrolling, drags and double or right clicks delivered to one window without moving the real pointer, application menus, exact window frames, bringing a window forward, killing a process, verifying window state, zooming into a window, full-screen capture at native size, and permission checks.',
}

/** Programs that are only ever used on the screen, so that opening one is desktop work. */
const SCREEN_PROGRAMS = 'calculator|notepad|mousepad|text editor|paint|file explorer|file manager|control panel|task manager|system settings|settings app|spotify|vlc|whatsapp|telegram'
/** What people say when something is to be done on the screen; narrow, since a wrong guess adds the tools to other work. */
const ON_SCREEN_WORK = [
  /\bon (?:this|my|the) (?:desktop|screen)\b/iu,
  /\b(?:the )?window (?:"|\u201c)|(?:"|\u201d) window\b/iu,
  new RegExp(String.raw`\b(?:open|start|launch|use|close|switch to)\s+(?:up\s+)?(?:the\s+|my\s+)?(?:${SCREEN_PROGRAMS})\b`, 'iu'),
  new RegExp(String.raw`\b(?:in|with|using)\s+(?:the\s+)?(?:${SCREEN_PROGRAMS})\b`, 'iu'),
  /\b(?:[Oo]pen|[Uu]se|[Ss]tart|[Ll]aunch|[Cc]lose|[Ii]n) the [A-Z][\w-]*(?: [A-Z][\w-]*)? app\b/u,
]

/**
 * Whether a request plainly asks for work on the screen.
 * @param text - what the person wrote.
 * @returns true when the desktop tools will be needed.
 */
export function asksForDesktop(text: string): boolean {
  return ON_SCREEN_WORK.some(pattern => pattern.test(text))
}

/** Driver tools in the `desktop` group on every platform; most others wait in `desktop-more`. */
const CLIPBOARD_TOOLS: ReadonlySet<string> = new Set(['clipboard_read', 'clipboard_write'])

/** Driver tools that find, read and operate windows, needed at hand where there are no whole-desktop tools (macOS). */
const WINDOW_TOOLS: ReadonlySet<string> = new Set([
  'list_apps', 'list_windows', 'get_window_state', 'launch_app', 'click', 'set_value', 'type_text',
])

/**
 * Whether a driver tool belongs in the `desktop` group beside the whole-desktop tools. Each driver tool definition costs
 * hundreds to thousands of tokens on every request, and the whole-desktop tools find, read and operate windows
 * themselves: in 769 conversations agents called the driver's own 11 times and the whole-desktop tools 2,600 times.
 * @param name - the driver's tool name.
 * @param platform - the Host's platform.
 * @returns true for the `desktop` group, false for `desktop-more`.
 */
export function isCoreDriverTool(name: string, platform: NodeJS.Platform): boolean {
  if (CLIPBOARD_TOOLS.has(name)) return true
  return platform !== 'win32' && platform !== 'linux' && WINDOW_TOOLS.has(name)
}

/** Driver tools left out of the essential set. */
export const NON_ESSENTIAL_TOOLS: ReadonlySet<string> = new Set([
  'start_recording', 'stop_recording', 'get_recording_state', 'replay_trajectory', 'install_ffmpeg',
  'move_cursor', 'get_cursor_position', 'set_agent_cursor_enabled', 'set_agent_cursor_motion', 'get_agent_cursor_state', 'set_agent_cursor_theme',
  'get_config', 'set_config', 'debug_window_info', 'health_report',
  'start_session', 'escalate_session', 'get_session', 'list_sessions', 'get_session_state', 'end_session',
])

const ToolCatalog = z.object({
  tools: z.array(z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.unknown().optional(),
  })),
})

/** DeepSeek's function-name alphabet and maximum length are protocol constants. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u

const GUIDANCE = `The cua_driver_native__* tools operate one window in the background; load the desktop-more group for those not in desktop. Discover the exact app and window, then get a fresh window snapshot before acting. Use element_token from that snapshot, or coordinates from its screenshot. A new snapshot of that window invalidates its earlier element tokens: never take a snapshot and act with older tokens in the same step, and after "element_token is stale" use only tokens from the newest snapshot. Pass element_index only together with that snapshot's snapshot_id. Select either target or the legacy pid/window_id fields; do not combine them.

Work with several applications by keeping each window's pid and window_id; actions on one window do not need it in front. Keep snapshots small: pass query to find specific controls, and include_screenshot=false when you only need fresh element tokens. Modern Notepad and other WinUI apps ignore posted shortcuts and typing; use desktop_keys and desktop_type (real keyboard input to the foreground window) for them. launch_app can return a window that was already open (Notepad, Calculator and browsers reuse one window): before typing, check the window title and contents, and never type into the person's own document; open a new tab or window for new work.

Prefer background delivery. A refusal does not authorize a foreground retry. Verify the requested outcome from fresh state after an action; a delivered click alone does not prove the outcome. After cancellation, inspect current state before retrying because completed input is not rolled back. Other sessions and applications may change the same desktop.

On macOS, cursor-overlay operations may return facility_unavailable even when screenshots and input work.`

/** The driver sees X11 windows only, so in a Wayland session it would send the model looking for windows it cannot list. */
const WAYLAND_GUIDANCE = 'In this Wayland session use the desktop_* tools for every app and window.'
  + ' The cua_driver_native__* tools see X11 windows only and find nothing for most apps.'

/**
 * Own one native runtime and expose its catalog through the MCP result adapter.
 * Startup failures roll back every registration. Unload removes tools, aborts
 * calls and image admission, awaits settlement and SDK shutdown, then releases computer use.
 * @param ctx - context providing the exclusive registration and tool services.
 * @returns after native import, runtime creation, and tool discovery complete.
 */
/**
 * Whether a driver result is the refusal for a labelled session that has ended.
 * @param parsed - the tool result.
 * @returns true when the driver asks for start_session to reuse the label.
 */
export function sessionEnded(parsed: unknown): boolean {
  if (typeof parsed !== 'object' || parsed === null || (parsed as { readonly isError?: unknown }).isError !== true) return false
  const refusal = (parsed as { readonly structuredContent?: { readonly refusal?: { readonly code?: unknown } } }).structuredContent?.refusal
  return refusal?.code === 'session_ended' || /this session has ended/iu.test(JSON.stringify(parsed))
}

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const essentialOnly = (config.toolset ?? 'essential') === 'essential'
  const onDemand = config.onDemand !== false
  const lifetime = new AbortController()
  const pending = new Set<Promise<unknown>>()
  let driver: NativeDriver | undefined
  // Cordis announces disposal before it awaits asynchronous plugin startup.
  ctx.on('internal/plugin', (fiber) => {
    if (fiber === ctx.fiber && fiber.uid === null) lifetime.abort()
  }, { global: true })
  // A Host started over SSH or as a service takes the display from the person's running desktop session. A service that
  // starts with the login, or at boot, comes before the desktop: its tools are added once the desktop is there.
  const desktopMissing = process.platform === 'linux' && !await adoptDesktopSession(process.env, runCommand)
  const late = desktopMissing && process.argv.includes('--unattended-preset')
  let ready: Promise<void> = Promise.resolve()
  const dispose = ctx.effect(function* () {
    yield ctx.computerUse.register(brandString<ComputerUseProviderName>('cua-driver-native'))
    yield async () => {
      lifetime.abort()
      // apply() reports startup failure; teardown still owns its native handle.
      await ready.catch(() => {})
      await Promise.allSettled(pending)
      if (driver !== undefined) {
        await driver.shutdown()
        driver.uniffiDestroy()
      }
    }
    const mount = () => ctx.plugin({
      name: 'computer-use-cua-driver-native-runtime',
      inject: ['tools', 'systemPrompt'],
      apply: mountRuntime,
    })
    if (late) {
      let child: ReturnType<typeof mount> | undefined
      yield async () => { await child?.dispose() }
      void waitForDesktopSession(process.env, runCommand, lifetime.signal).then(async (found) => {
        if (!found) return
        child = mount()
        ready = Promise.resolve(child).then(() => {})
        await ready
        ctx.logger.info('desktop control: the desktop session started, its tools are available')
      }).catch((error: unknown) => { ctx.logger.warn('desktop control did not start with the desktop session', error) })
      return
    }
    const child = mount()
    yield child.dispose
    ready = Promise.resolve(child).then(() => {})
  }, 'computer-use-cua-driver-native.runtime')
  try {
    await ready
  } catch (error) {
    await dispose()
    throw error
  }

  /** The child owns tool registrations; the outer effect owns native teardown. */
  async function mountRuntime(inner: Context): Promise<void> {
    const { CuaDriver } = await import('@trycua/cua-driver')
    lifetime.signal.throwIfAborted()
    // The generated constructor returns its class with an owned binding handle,
    // but declares only CuaDriverLike, which omits uniffiDestroy().
    const activeDriver = driver = CuaDriver.create(undefined) as NativeDriver
    const catalog = ToolCatalog.parse(JSON.parse(await activeDriver.listToolsJson({ signal: lifetime.signal })))
    lifetime.signal.throwIfAborted()
    const wayland = process.platform === 'linux' && process.env['XDG_SESSION_TYPE'] === 'wayland'
    const blockedApps = (): readonly BlockedApp[] => ctx.get('mcpDirectory')?.blockedApps() ?? []
    const names = new Set<string>()
    const snapshots = new SnapshotWindows()
    for (const tool of catalog.tools) {
      if (essentialOnly && NON_ESSENTIAL_TOOLS.has(tool.name)) continue
      const publicName = `cua_driver_native__${tool.name}`
      if (!TOOL_NAME.test(publicName)) {
        throw new CuaDriverError(
          `Cua Driver tool "${tool.name}" exceeds the supported function-name format`,
          'CUA_DRIVER_INVALID_RESULT',
        )
      }
      if (names.has(publicName)) {
        throw new CuaDriverError(`Cua Driver listed tool "${tool.name}" more than once`, 'CUA_DRIVER_INVALID_RESULT')
      }
      names.add(publicName)
      const definition = createMcpToolDefinition(inner, {
        name: publicName,
        rawName: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        async call(args, execution) {
          const combined = AbortSignal.any([execution.signal, lifetime.signal])
          combined.throwIfAborted()
          // These tools reach a window by its number alone, so they cannot tell whose it is.
          if (!CLIPBOARD_TOOLS.has(tool.name) && blockedApps().length > 0) {
            throw new CuaDriverError(
              'The person keeps some apps from agents, so only the desktop_* tools may be used: they check every window. Load the desktop group.',
              'CUA_DRIVER_REJECTED',
            )
          }
          const sent = withSnapshotDefaults(tool.name, snapshots.complete(args))
          const payload = JSON.stringify(sent)
          const invoke = async (name: string, body: string): Promise<unknown> => {
            const result = await activeDriver.callTool(name, body, { signal: combined }).catch((error: unknown) => {
              combined.throwIfAborted()
              throw new CuaDriverError(error instanceof Error ? error.message : String(error), 'CUA_DRIVER_FAILED', { cause: error })
            })
            combined.throwIfAborted()
            try {
              const value: unknown = JSON.parse(result.rawJson)
              return value
            } catch (error) {
              throw new CuaDriverError(`Cua Driver tool "${name}" returned a result that is not JSON`, 'CUA_DRIVER_INVALID_RESULT', { cause: error })
            }
          }
          let parsed = await invoke(tool.name, payload)
          // A labelled session ends when the driver cleans it up (idle, a restart, an end_session); the driver then refuses
          // every call that names the label until start_session reuses it. Start it again and repeat the call once.
          const label = (sent as { readonly session?: unknown }).session
          if (typeof label === 'string' && label !== '' && tool.name !== 'start_session' && tool.name !== 'end_session' && sessionEnded(parsed)) {
            await invoke('start_session', JSON.stringify({ session: label }))
            parsed = await invoke(tool.name, payload)
          }
          snapshots.remember(tool.name, sent, parsed)
          return withSnapshotIdentity(tool.name, parsed)
        },
      })
      let registerOptions: { group?: typeof DESKTOP_GROUP } = {}
      if (onDemand) {
        registerOptions = { group: isCoreDriverTool(tool.name, process.platform) && !wayland ? DESKTOP_GROUP : DESKTOP_MORE_GROUP }
      }
      inner.tools.register(definition, registerOptions)
    }
    inner.on('tools/execute', async (exec, next) => {
      if (!names.has(exec.name)) return next()
      const upstream = exec.signal
      exec.signal = AbortSignal.any([upstream, lifetime.signal])
      const operation = Promise.resolve().then(next)
      pending.add(operation)
      try {
        return await operation
      } finally {
        pending.delete(operation)
        exec.signal = upstream
      }
    })
    observeToolActions(inner, names, execution => execution.arguments)
    /** Whether the viewing Agent can call tools of one of these groups, and so needs their guidance. */
    const offered = (scope: object | undefined, ...groups: readonly { readonly name: string }[]): boolean =>
      !onDemand || scope === undefined || groups.some(group => inner.tools.groups.isLoaded(scope, group.name))
    inner.systemPrompt.section({
      name: 'computer-use:cua-driver-native',
      order: inner.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: ({ scope }) => {
        if (!offered(scope, DESKTOP_GROUP, DESKTOP_MORE_GROUP)) return ''
        return wayland ? WAYLAND_GUIDANCE : GUIDANCE
      },
      retirement: 'The instructions for computer-use:cua-driver-native no longer apply.',
    })
    // On a Linux Wayland desktop, set up prompt-free input and screenshots once, before the first desktop action needs
    // them; the backend reads YDOTOOL_SOCKET and the ydotoold service when it chooses its input route.
    if (process.platform === 'linux' && config.linuxPermissionSetup !== false && !process.argv.includes('--unattended-preset')) {
      void ensureLinuxDesktopPermissions({ markerPath: join(resolveDshHome(), 'cua', 'linux-permissions.json') })
        .then((outcome) => { inner.logger.info('Linux desktop permission setup: %s', outcome) })
        .catch((error: unknown) => { inner.logger.warn('Linux desktop permission setup failed: %s', error) })
    }
    // Whole-screen capture and pointer input on every connected display, not only the primary one.
    const displays = displayBackend(process.platform, { elevation: config.elevation ?? 'ask' })
    if (displays !== undefined) {
      inner.effect(() => () => { displays.close() }, 'computer-use-cua-driver-native.desktop-helper')
      registerDisplayTools(inner, displays, onDemand ? DESKTOP_GROUP : undefined, {
        blockedApps,
        installedNames: async () => (await ctx.get('mcpDirectory')?.installedApps() ?? []).map(app => app.name),
      })
      // Loading the group is a model step of its own; a request that plainly is for the screen starts with it loaded.
      if (onDemand) {
        // The message is claimed right before the step's tools are gathered; at agent/pre-step they already are.
        inner.on('agent/inbox/claimed', ({ agent, message }) => {
          if (message.source.kind !== 'user' || inner.tools.groups.isLoaded(agent, DESKTOP_GROUP.name)) return
          if (asksForDesktop(extractTextContent(message.content, { separator: ' ' }))) inner.tools.loadGroups(agent, [DESKTOP_GROUP.name])
        })
      }
      inner.systemPrompt.section({
        name: 'computer-use:displays',
        order: inner.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
        text: ({ scope }) => offered(scope, DESKTOP_GROUP) ? DISPLAY_GUIDANCE : '',
      })
    }
  }
}
