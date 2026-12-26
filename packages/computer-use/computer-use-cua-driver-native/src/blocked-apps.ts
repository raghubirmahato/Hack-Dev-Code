/**
 * Apps the person never lets agents use: the whole-desktop tools neither open, read, picture nor operate them. This is a
 * rule for these tools, not a security boundary: a shell command can still start any program.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/blocked-apps
 */

import { CuaDriverError } from './error.ts'
import type { CaptureArea, DisplayBackend, WindowInfo } from './displays.ts'

/** An app agents must not use, as App control knows it. */
export interface BlockedApp {
  /** The name the desktop shows. */
  readonly name: string
  /** Path of its program, when known. */
  readonly executable?: string | undefined
  /** Store, Flatpak or desktop entry id, when it has one. */
  readonly packageId?: string | undefined
}

/** The Windows process that draws the frame of Store apps; the title says which app it is. */
const STORE_FRAME = 'applicationframehost'
/** Linux cuts process names after this many characters. */
const SHORT_NAME = 15

const plain = (text: string): string => text.toLowerCase().replace(/\.(?:exe|desktop|appimage)$/u, '').trim()
const stemOf = (path: string): string => plain(path.split(/[\\/]/u).pop() ?? '')
const packageOf = (app: BlockedApp): string => plain(app.packageId?.split('!')[0] ?? '')

/** The names an app's windows and commands go by. */
function namesOf(app: BlockedApp): Set<string> {
  const id = packageOf(app)
  const names = [plain(app.name), stemOf(app.executable ?? ''), id, id.split('.').pop() ?? '', id.split('_')[0] ?? '']
  return new Set(names.filter(name => name.length > 1))
}

/**
 * The blocked app a window belongs to.
 * @param blocked - the apps agents must not use.
 * @param window - the window.
 * @returns the app, or undefined when the window may be used.
 */
export function blockedWindow(
  blocked: readonly BlockedApp[], window: Pick<WindowInfo, 'process' | 'title' | 'app'>,
): BlockedApp | undefined {
  const process = plain(window.process)
  const title = window.title.toLowerCase()
  return blocked.find((app) => {
    const names = namesOf(app)
    if (names.has(process) || names.has(stemOf(window.process))) return true
    if (process.length === SHORT_NAME && [...names].some(name => name.startsWith(process))) return true
    if (window.app !== undefined && names.has(plain(window.app))) return true
    // A window whose program is not known, or only its frame, is told by the name its title ends with.
    if (process !== STORE_FRAME && process !== '') return false
    const name = app.name.toLowerCase()
    return title === name || title.endsWith(` - ${name}`) || title.endsWith(` \u2014 ${name}`)
  })
}

/**
 * The blocked app a launch asks for.
 * @param blocked - the apps agents must not use.
 * @param asked - the name or command.
 * @returns the app, or undefined.
 */
export function blockedLaunch(blocked: readonly BlockedApp[], asked: string): BlockedApp | undefined {
  const wanted = plain(asked)
  const program = stemOf(asked.replace(/^"([^"]+)".*$/u, '$1'))
  const first = stemOf(asked.trim().split(/\s+/u)[0] ?? '')
  return blocked.find((app) => {
    const names = namesOf(app)
    return names.has(wanted) || names.has(program) || names.has(first)
  })
}

function refuse(app: BlockedApp): never {
  throw new CuaDriverError(
    `The person does not let agents use ${app.name} (Settings, Customize, App control). Nothing was done. Do not look for another way `
    + 'into it; if the task needs it, tell the person.',
    'CUA_DRIVER_REJECTED',
  )
}

type Box = Pick<WindowInfo, 'x' | 'y' | 'width' | 'height'>

/** The part two rectangles share, or undefined. */
function shared(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}

function contains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}

/**
 * The backend with every method refusing the apps agents must not use. While there are none, calls pass straight through.
 * @param backend - platform backend.
 * @param blockedApps - the apps agents must not use now; asked at every call, so a change counts at once.
 * @returns the guarded backend.
 */
export function guardedBackend(backend: DisplayBackend, blockedApps: () => readonly BlockedApp[]): DisplayBackend {
  const checkWindow = (window: WindowInfo | undefined): void => {
    const app = window === undefined ? undefined : blockedWindow(blockedApps(), window)
    if (app !== undefined) refuse(app)
  }
  const checkHandle = async (handle: number): Promise<void> => {
    checkWindow((await backend.windows()).find(window => window.handle === handle))
  }
  const checkFront = async (): Promise<void> => { checkWindow((await backend.windows()).find(window => window.foreground)) }
  const checkPoint = async (x: number, y: number): Promise<void> => {
    const windows = await backend.windows()
    const handle = await backend.windowAt?.(Math.round(x), Math.round(y))
    if (handle !== undefined) {
      checkWindow(windows.find(window => window.handle === handle))
      return
    }
    // Which window is on top is not known: the one in front if it is there, else any of the blocked ones.
    const there = windows.filter(window => !window.minimized && contains(window, { x, y, width: 1, height: 1 }))
    const front = there.find(window => window.foreground)
    for (const window of front === undefined ? there : [front]) checkWindow(window)
  }
  const checkArea = async (area: CaptureArea | undefined): Promise<void> => {
    const windows = await backend.windows()
    const front = windows.find(window => window.foreground && !window.minimized)
    for (const window of windows) {
      if (window.minimized) continue
      const seen = area === undefined ? window : shared(window, area)
      if (seen !== undefined && (window === front || front === undefined || !contains(front, seen))) checkWindow(window)
    }
  }
  const checks: {
    readonly [Method in keyof DisplayBackend]?: (...args: Parameters<NonNullable<DisplayBackend[Method]>>) => Promise<void> | void
  } = {
    capture: (_path, area) => checkArea(area),
    ocr: area => checkArea(area),
    captureWindow: (_path, window) => { checkWindow(window) },
    ocrWindow: (window) => { checkWindow(window) },
    pointer: async (x, y, button) => { if (button !== 'none') await checkPoint(x, y) },
    drag: async (fromX, fromY, toX, toY) => {
      await checkPoint(fromX, fromY)
      await checkPoint(toX, toY)
    },
    scroll: (x, y) => checkPoint(x, y),
    // Letting go of what is held is always allowed, or it would stay down.
    pressButton: async (x, y, _button, down) => {
      if (!down) return
      if (x === undefined || y === undefined) await checkFront()
      else await checkPoint(x, y)
    },
    holdKeys: async (_chord, down) => { if (down) await checkFront() },
    keys: () => checkFront(),
    type: () => checkFront(),
    window: handle => checkHandle(handle),
    readText: handle => checkHandle(handle),
    tabCount: handle => checkHandle(handle),
    place: handle => checkHandle(handle),
    findElements: handle => checkHandle(handle),
    elementAction: handle => checkHandle(handle),
    elementLine: handle => checkHandle(handle),
    elementText: handle => checkHandle(handle),
    elementPoint: handle => checkHandle(handle),
    launch: (asked) => {
      const app = blockedLaunch(blockedApps(), asked)
      if (app !== undefined) refuse(app)
    },
  }
  /** The titles of blocked windows can tell what the person is doing there, such as the subject of a mail. */
  const windows = async (): Promise<WindowInfo[]> => (await backend.windows()).map((window) => {
    const app = blockedWindow(blockedApps(), window)
    return app === undefined ? window : { ...window, title: `${app.name} (the person does not let agents use it)` }
  })
  return new Proxy(backend, {
    get(target, key, receiver): unknown {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof key !== 'string' || typeof value !== 'function' || blockedApps().length === 0) return value
      if (key === 'windows') return windows
      const check = (checks as Readonly<Record<string, ((...args: unknown[]) => Promise<void> | void) | undefined>>)[key]
      if (check === undefined) return value
      return async (...args: unknown[]): Promise<unknown> => {
        await check(...args)
        const result: unknown = await Reflect.apply(value, target, args)
        return result
      }
    },
  })
}
