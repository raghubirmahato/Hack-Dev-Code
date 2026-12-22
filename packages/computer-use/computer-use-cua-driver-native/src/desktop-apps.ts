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
    app => app.genericName.toLowerCase() === query,
    app => app.name.toLowerCase().startsWith(query),
    app => words.every(word => `${app.name} ${app.genericName} ${app.id}`.toLowerCase().includes(word)),
  ]
  for (const fits of tiers) {
    const found = apps.filter(fits)
    if (found.length > 0) return found.toSorted((a, b) => a.name.length - b.name.length || a.id.localeCompare(b.id))
  }
  return []
}

/**
 * Read the app menu's entries; an entry in an earlier folder replaces one of the same id in a later one.
 * @param env - gives XDG_DATA_HOME and XDG_DATA_DIRS.
 * @returns every app the menu shows.
 */
export async function desktopApps(env: Readonly<Record<string, string | undefined>>): Promise<DesktopApp[]> {
  const home = env['XDG_DATA_HOME'] ?? ''
  const shared = env['XDG_DATA_DIRS'] ?? ''
  const roots = [home.length > 0 ? home : join(homedir(), '.local', 'share'), ...(shared.length > 0 ? shared : '/usr/local/share:/usr/share').split(':')]
  const apps = new Map<string, DesktopApp | undefined>()
  for (const root of roots) {
    const folder = join(root, 'applications')
    // Not every folder of the list exists.
    const files = await readdir(folder).catch((): string[] => [])
    for (const file of files) {
      const id = file.replace(/\.desktop$/u, '')
      if (id === file || apps.has(id)) continue
      apps.set(id, parseDesktopEntry(id, await readFile(join(folder, file), 'utf8').catch(() => '')))
    }
  }
  return [...apps.values()].filter(app => app !== undefined)
}
