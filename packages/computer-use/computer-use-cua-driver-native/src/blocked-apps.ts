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
  /** Names its windows are reported with, when App control worked them out. */
  readonly programs?: readonly string[] | undefined
  /** True for a website installed as an app, whose windows are the browser's. */
  readonly webApp?: boolean | undefined
}

/** Browsers, whose windows show a website installed as an app under its own name. */
const BROWSERS = new RegExp(
  '^(?:(?:google-)?chrome(?:-stable)?|chromium(?:-browser)?|msedge|microsoft-edge(?:-stable)?|brave(?:-browser)?|vivaldi(?:-bin)?)$', 'u',
)

/** The Windows process that draws the frame of Store apps; the title says which app it is. */
const STORE_FRAME = 'applicationframehost'
/** Programs that run many apps, whose windows are told apart by their titles. */
const HOSTS = new RegExp(
  String.raw`^(?:${STORE_FRAME}|cmd|conhost|windowsterminal|powershell|pwsh|wscript|mshta|javaw?|python[\d.]*w?|perl|ruby|node|electron\d*|mono|wine(?:64)?(?:-preloader)?|`
  + String.raw`gjs(?:-console)?|soffice(?:\.bin)?|libreoffice|sh|bash)?$`, 'u',
)
/** Linux cuts process names after this many characters. */
const SHORT_NAME = 15

const plain = (text: string): string => text.toLowerCase().replace(/\.(?:exe|desktop|appimage|lnk)$/u, '').trim()
const stemOf = (path: string): string => plain(path.split(/[\\/]/u).pop() ?? '')
const packageOf = (app: BlockedApp): string => plain(app.packageId?.split('!')[0] ?? '')

/** The names an app's windows and commands go by; not that of a program which only runs it. */
function namesOf(app: BlockedApp): Set<string> {
  const id = packageOf(app), family = id.split('_')[0] ?? ''
  const program = stemOf(app.executable ?? '')
  // Saved before the programs were worked out: a host's name may stand for any app.
  const programs = app.programs?.map(plain) ?? (HOSTS.test(program) ? [] : [program])
  return new Set([plain(app.name), ...programs, id, id.split('.').pop() ?? '', family, family.split('.').pop() ?? ''].filter(name => name.length > 1))
}

/**
 * The blocked app a window belongs to.
 * @param blocked - the apps agents must not use.
 * @param window - the window.
 * @returns the app, or undefined when the window may be used.
 */
export function blockedWindow(
  blocked: readonly BlockedApp[], window: Pick<WindowInfo, 'process' | 'title' | 'app' | 'appId'>,
): BlockedApp | undefined {
  const process = plain(window.process)
  const title = window.title.toLowerCase()
  return blocked.find((app) => {
    const names = namesOf(app)
    if ([process, stemOf(window.process), plain(window.appId ?? ''), plain(window.app ?? '')].some(name => names.has(name))) return true
    // A browser's own windows end with its name; that of an installed website begins with the website's.
    if (app.webApp === true && BROWSERS.test(process)) {
      const name = app.name.toLowerCase()
      return title === name || (title.startsWith(`${name} - `) && !/ - (?:google chrome|chromium|.*edge|brave|vivaldi)$/u.test(title))
    }
    if (process.length === SHORT_NAME && [...names].some(name => name.startsWith(process))) return true
    // A window whose program is not known, or runs other apps too, is told by the name its title has at either end.
    if (!HOSTS.test(process)) return false
    const name = app.name.toLowerCase()
    return title === name || / [-\u2013\u2014|] /u.test(title)
      && [title.split(/ [-\u2013\u2014|] /u).at(-1), title.split(/ [-\u2013\u2014|] /u)[0]].includes(name)
  })
}

/** A blocked app that a launch may mean, and whether there is no doubt about it. */
export interface BlockedLaunch {
  readonly app: BlockedApp
  /** False when only a part of a name fits, or the first word of a longer one: another app may have exactly that name. */
  readonly certain: boolean
}

/**
 * The blocked app a launch asks for. A launcher also takes a part of a name, so a part of a blocked name counts too.
 * @param blocked - the apps agents must not use.
 * @param asked - the name or command.
 * @returns the app, or undefined.
 */
export function blockedLaunch(blocked: readonly BlockedApp[], asked: string): BlockedLaunch | undefined {
  const text = asked.trim(), wanted = plain(text)
  const file = text.replace(/^"([^"]+)".*$/u, '$1'), path = /[\\/]/u.test(file)
  const whole = path || /\.exe\b/iu.test(text)
  const given = [wanted, stemOf(file), plain(text.replace(/^shell:appsfolder\\/iu, '').split('!')[0] ?? '')]
  const first = stemOf(text.split(/\s+/u)[0] ?? '')
  let doubtful: BlockedApp | undefined
  for (const app of blocked) {
    const names = namesOf(app)
    const same = app.executable !== undefined && app.programs?.length !== 0 && app.webApp !== true
      && file.toLowerCase() === app.executable.toLowerCase()
    if (same || given.some(name => names.has(name))) return { app, certain: true }
    // A command with arguments, or the first word of another app's longer name.
    if (names.has(first) || (!whole && wanted.length > 1 && plain(app.name).includes(wanted))) doubtful ??= app
  }
  return doubtful === undefined ? undefined : { app: doubtful, certain: /\s-{1,2}\w/u.test(text) }
}

/**
 * The blocked app that opening a file, folder or address starts; not one whose name a folder on the way happens to have.
 * @param blocked - the apps agents must not use.
 * @param target - the file, folder or address.
 * @returns the app, or undefined.
 */
export function blockedTarget(blocked: readonly BlockedApp[], target: string): BlockedApp | undefined {
  const text = target.trim().replace(/^"(.*)"$/u, '$1')
  const store = /^shell:appsfolder\\(.+)$/iu.exec(text)?.[1]
  return blocked.find((app) => {
    if (store !== undefined) {
      const id = plain(store.split('!')[0] ?? '')
      return packageOf(app) === id || namesOf(app).has(id)
    }
    if (app.executable !== undefined && app.programs?.length !== 0 && text.toLowerCase() === app.executable.toLowerCase()) return true
    // A bare word is looked up like a command, so it starts a program.
    const starts = /\.(?:exe|lnk|desktop|appimage)$/iu.test(text) || !/[\\/:]/u.test(text)
    return starts && namesOf(app).has(stemOf(text))
  })
}

function refuse(app: BlockedApp, hint = ''): never {
  throw new CuaDriverError(
    `The person does not let agents use ${app.name} (Settings, Customize, App control). Nothing was done. Do not look for another way `
    + `into it; if the task needs it, tell the person.${hint}`,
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
 * @param installedNames - the names of all installed apps, to tell another app's exact name from a part of a blocked one.
 * @returns the guarded backend.
 */
export function guardedBackend(
  backend: DisplayBackend,
  blockedApps: () => readonly BlockedApp[],
  installedNames: () => Promise<readonly string[]> = () => Promise.resolve([]),
): DisplayBackend {
  const checkWindow = (window: WindowInfo | undefined): void => {
    const app = window === undefined ? undefined : blockedWindow(blockedApps(), window)
    if (app !== undefined) refuse(app)
  }
  const checkHandle = async (handle: number): Promise<void> => {
    checkWindow((await backend.windows()).find(window => window.handle === handle))
  }
  /** What is in front is not listed: a menu or an untitled window, which may be one of a blocked app that is open. */
  const checkUnlisted = (windows: readonly WindowInfo[]): void => {
    for (const window of windows) if (!window.minimized) checkWindow(window)
  }
  const checkSeen = async (): Promise<void> => {
    if (await backend.hidesWindows?.() !== true) return
    throw new CuaDriverError(
      'The person keeps some apps from agents, and this desktop does not tell which windows are on the screen, so nothing is pictured, '
      + 'clicked or typed there. Tell the person: desktop_setup says how the windows can be listed.',
      'CUA_DRIVER_REJECTED',
    )
  }
  const checkFront = async (): Promise<void> => {
    await checkSeen()
    const windows = await backend.windows()
    const front = windows.find(window => window.foreground)
    if (front === undefined) checkUnlisted(windows)
    else checkWindow(front)
  }
  const checkPoint = async (x: number, y: number): Promise<void> => {
    await checkSeen()
    const windows = await backend.windows()
    const handle = await backend.windowAt?.(Math.round(x), Math.round(y))
    const listed = windows.find(window => window.handle === handle)
    if (listed !== undefined) {
      checkWindow(listed)
      return
    }
    const front = windows.find(window => window.foreground)
    // A menu lies over the window it belongs to, or beside it, and is not listed itself.
    if (handle !== undefined && handle !== 0) {
      if (front === undefined) checkUnlisted(windows)
      else checkWindow(front)
      return
    }
    // Which window is on top is not known: the one in front if it is there, else any of the blocked ones.
    const there = windows.filter(window => !window.minimized && contains(window, { x, y, width: 1, height: 1 }))
    for (const window of front !== undefined && there.includes(front) ? [front] : there) checkWindow(window)
  }
  const checkArea = async (area: CaptureArea | undefined): Promise<void> => {
    await checkSeen()
    const windows = await backend.windows()
    const front = windows.find(window => window.foreground && !window.minimized)
    for (const window of windows) {
      if (window.minimized) continue
      const seen = area === undefined ? window : shared(window, area)
      if (seen !== undefined && (window === front || front === undefined || !contains(front, seen))) checkWindow(window)
    }
  }
  const checkLaunch = async (asked: string): Promise<void> => {
    const hit = blockedLaunch(blockedApps(), asked)
    if (hit === undefined) return
    if (hit.certain) refuse(hit.app)
    const names = await installedNames().catch((): readonly string[] => [])
    if (names.some(name => plain(name) === plain(asked) && plain(name) !== plain(hit.app.name))) return
    refuse(hit.app, ` If another app was meant, "${asked.trim()}" is not enough to tell it apart: give its full name as the app menu shows it.`)
  }
  const checks: {
    readonly [Method in keyof DisplayBackend]?: (...args: Parameters<NonNullable<DisplayBackend[Method]>>) => Promise<void> | void
  } = {
    capture: (_path, area) => checkArea(area),
    ocr: area => checkArea(area),
    // By handle: the window given has the title agents see, which no longer tells whose it is.
    captureWindow: (_path, window) => checkHandle(window.handle),
    ocrWindow: window => checkHandle(window.handle),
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
    launch: asked => checkLaunch(asked),
    open: (target) => {
      const app = blockedTarget(blockedApps(), target)
      if (app !== undefined) refuse(app)
    },
  }
  /** Take the titles of blocked windows out of what another window shows, such as the taskbar. */
  const withoutTitles = async (text: string): Promise<string> => {
    const titles = (await backend.windows()).filter(window => window.title.length > 3 && blockedWindow(blockedApps(), window) !== undefined)
    return titles.reduce((shown, { title }) => shown.replaceAll(title, '(hidden)'), text)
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
        return (key === 'readText' || key === 'findElements') && typeof result === 'string' ? withoutTitles(result) : result
      }
    },
  })
}
