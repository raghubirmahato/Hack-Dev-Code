/**
 * The names an installed app's running programs go by, so that the tools which operate the desktop recognise its windows:
 * the program a shortcut or menu entry names is often only a starter of another one.
 */

import { readFileSync, realpathSync } from 'node:fs'
import { basename, posix, win32 } from 'node:path'
import type { InstalledApp } from './app-discovery.ts'

/** Programs that run many different apps, so that their name says nothing about which one a window belongs to. */
const HOSTS = new RegExp(
  String.raw`^(?:cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|explorer|conhost|wt|javaw?|python[\d.]*w?|perl|ruby|node|electron\d*|mono|wine(?:64)?|`
  + String.raw`sh|bash|zsh|dash|env|flatpak|snap|gjs|soffice(?:\.bin)?|libreoffice|steam|(?:.*-)?terminal(?:-emulator)?|xterm|konsole)$`, 'iu',
)

const stem = (path: string): string => (path.includes('\\') ? win32.basename(path) : posix.basename(path)).replace(/\.(?:exe|desktop|appimage)$/iu, '')

/** The programs a starter script runs in the end: the last part of every path in its `exec` lines. */
function startedBy(file: string): string[] {
  let text: string
  try {
    text = readFileSync(file, 'latin1').slice(0, 64_000)
  } catch (error) {
    // Not readable: its own name has to do.
    void error
    return []
  }
  if (!text.startsWith('#!')) return []
  return [...text.matchAll(/^[ \t]*(?:exec\b|"?\$\{?\w+\}?\/)(.*)$/gmu)].flatMap(([line]) =>
    [...line.matchAll(/\/([\w.+-]+)(?=["'\s]|$)/gu)].map(([, name = '']) => name).filter(name => name !== 'null'))
}

/**
 * The names an app's windows are reported with.
 * @param app - the installed app.
 * @param windowClass - the window class its menu entry names, on Linux.
 * @param platform - the operating system.
 * @returns program names and window classes, without the names of hosts that run other apps too.
 */
export function programNames(app: InstalledApp, windowClass?: string, platform: NodeJS.Platform = process.platform): string[] {
  const names: string[] = []
  if (app.executable !== undefined) {
    names.push(stem(app.executable))
    if (platform === 'linux') {
      try {
        const real = realpathSync(app.executable)
        names.push(basename(real), ...startedBy(real))
      } catch (error) {
        // Gone or a dangling link: the name the menu gives stays.
        void error
      }
    }
  }
  const own = names.filter(name => name !== '' && !HOSTS.test(name))
  return [...new Set([...own, ...windowClass === undefined || windowClass === '' ? [] : [windowClass]].map(name => name.toLowerCase()))]
}

/**
 * Whether two entries of the installed-app list are the same program, such as a browser and a shortcut to one of its
 * profiles.
 * @param one - an app.
 * @param other - another.
 * @returns true when they share their package or a program that is not a host of other apps.
 */
export function sameProgram(
  one: Pick<InstalledApp, 'executable' | 'packageId' | 'kind'>, other: Pick<InstalledApp, 'executable' | 'packageId' | 'kind'>,
): boolean {
  if (one.kind !== 'desktop' && one.packageId !== undefined && one.packageId === other.packageId) return true
  return one.executable !== undefined && !HOSTS.test(stem(one.executable))
    && one.executable.toLowerCase() === other.executable?.toLowerCase()
}
