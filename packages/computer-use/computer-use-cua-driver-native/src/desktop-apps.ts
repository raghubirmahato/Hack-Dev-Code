/**
 * Linux apps by the name people know them by: `Calculator` rather than `gnome-calculator`, read from the entries of the
 * app menu.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/desktop-apps
 */

import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** One entry of the app menu. */
export interface DesktopApp {
  /** The entry's id, which `gtk-launch` starts, without `.desktop`. */
  readonly id: string
  readonly name: string
  /** What kind of app it is, such as `Text Editor`. */
  readonly genericName: string
  /** The app's own name, where the system shows its entry under another one, as Kali does. */
  readonly ownName?: string
}

/**
 * Read one `.desktop` file.
 * @param id - its name without `.desktop`.
 * @param text - its contents.
 * @returns the app, or undefined for an entry the menu does not show.
 */
export function parseDesktopEntry(id: string, text: string): DesktopApp | undefined {
  const start = text.indexOf('[Desktop Entry]')
  if (start < 0) return undefined
  const section = text.slice(start + '[Desktop Entry]'.length).split(/^\[/mu)[0] ?? ''
  const value = (key: string): string => new RegExp(`^${key}[ \\t]*=[ \\t]*(.*)$`, 'mu').exec(section)?.[1]?.trim() ?? ''
  const name = value('Name')
  if (name === '' || value('NoDisplay') === 'true' || value('Hidden') === 'true' || value('Type') !== 'Application') return undefined
  return { id, name, genericName: value('GenericName') }
}

/**
 * The apps whose name fits best: the same name, else one that starts with it or has all of its words.
 * @param apps - the app menu.
 * @param wanted - the name asked for.
 * @returns the best fits, shortest name first; more than one when the name is not enough to tell.
 */
export function matchApps(apps: readonly DesktopApp[], wanted: string): DesktopApp[] {
  const query = wanted.trim().toLowerCase()
  if (query === '') return []
  const words = query.split(/\s+/u)
  const tiers: ((app: DesktopApp) => boolean)[] = [
    app => app.name.toLowerCase() === query,
    app => app.ownName?.toLowerCase() === query,
    app => app.genericName.toLowerCase() === query,
    app => app.name.toLowerCase().startsWith(query),
    app => words.every(word => `${app.name} ${app.ownName ?? ''} ${app.genericName} ${app.id}`.toLowerCase().includes(word)),
  ]
  for (const fits of tiers) {
    const found = apps.filter(fits)
    if (found.length > 0) return found.toSorted((a, b) => a.name.length - b.name.length || a.id.localeCompare(b.id))
  }
  return []
}

/**
 * Apps to suggest when none has all words of a name: those that share its most telling word.
 * @param apps - the app menu.
 * @param wanted - the name that fits no app.
 * @returns at most six apps, shortest name first.
 */
export function similarApps(apps: readonly DesktopApp[], wanted: string): DesktopApp[] {
  const words = wanted.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 4)
  const fits = words.map(word => matchApps(apps, word)).filter(found => found.length > 0 && found.length <= 6)
  return fits.toSorted((a, b) => a.length - b.length)[0] ?? []
}

/**
 * The shared data folders of the app menu, with those of Flatpak and Snap, which a program started over SSH or as a
 * service is not told about.
 * @param env - gives XDG_DATA_DIRS.
 * @returns the folders, separated by colons as in XDG_DATA_DIRS.
 */
export function sharedDataDirs(env: Readonly<Record<string, string | undefined>>): string {
  const given = env['XDG_DATA_DIRS'] ?? ''
  return [...new Set([
    ...(given.length > 0 ? given : '/usr/local/share:/usr/share').split(':'),
    join(homedir(), '.local', 'share', 'flatpak', 'exports', 'share'), '/var/lib/flatpak/exports/share', '/var/lib/snapd/desktop',
  ])].join(':')
}

/**
 * Read the app menu's entries; an entry in an earlier folder replaces one of the same id in a later one.
 * @param env - gives XDG_DATA_HOME and XDG_DATA_DIRS.
 * @returns every app the menu shows.
 */
export async function desktopApps(env: Readonly<Record<string, string | undefined>>): Promise<DesktopApp[]> {
  const home = env['XDG_DATA_HOME'] ?? ''
  const roots = [home.length > 0 ? home : join(homedir(), '.local', 'share'), ...sharedDataDirs(env).split(':')]
  const apps = new Map<string, DesktopApp | undefined>()
  const ownNames = new Map<string, string>()
  const read = async (folder: string, prefix: string): Promise<void> => {
    // Not every folder of the list exists.
    const files = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      // An entry in a subfolder has the folder in its id: kde/okular.desktop is kde-okular.
      if (file.isDirectory() && prefix === '') await read(join(folder, file.name), `${file.name}-`)
      const name = file.name.replace(/\.desktop$/u, ''), id = `${prefix}${name}`
      // Kali names menu entries after the command and keeps the app's own entry beside it, set aside under such a name.
      const aside = /^(.+)\.desktop\.disabled-by-[\w-]+$/u.exec(file.name)?.[1]
      if (aside !== undefined) {
        const own = parseDesktopEntry(aside, await readFile(join(folder, file.name), 'utf8').catch(() => ''))
        if (own !== undefined && !ownNames.has(`${prefix}${aside}`)) ownNames.set(`${prefix}${aside}`, own.name)
        continue
      }
      if (name === file.name || apps.has(id)) continue
      apps.set(id, parseDesktopEntry(id, await readFile(join(folder, file.name), 'utf8').catch(() => '')))
    }
  }
  for (const root of roots) await read(join(root, 'applications'), '')
  return [...apps.values()].filter(app => app !== undefined).map((app) => {
    const ownName = ownNames.get(app.id)
    return ownName === undefined || ownName === app.name ? app : { ...app, ownName }
  })
}
