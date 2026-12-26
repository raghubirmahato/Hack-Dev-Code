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
  + String.raw`sh|bash|zsh|dash|env|flatpak|snap|gjs|soffice(?:\.bin)?|libreoffice|steam|(?:chrome|msedge|brave|vivaldi)_proxy|xterm|konsole)$`, 'iu',
)

/**
 * The website an installed web app opens, from the arguments its shortcut gives the browser.
 * @param app - the installed app.
 * @returns the website's address or id, or undefined for any other app.
 */
export function webAppOf(app: Pick<InstalledApp, 'launch'>): string | undefined {
  return app.launch.map(arg => /^--app(?:-id)?=(.+)$/u.exec(arg)?.[1]).find(site => site !== undefined)
}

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
 * @returns program names and window classes; without those of a program that is only the host of this app.
 */
export function programNames(app: InstalledApp, windowClass?: string, platform: NodeJS.Platform = process.platform): string[] {
  const names: string[] = []
  // A website installed as an app runs in the browser, whose other windows are not this app.
  if (app.executable !== undefined && webAppOf(app) === undefined) {
    names.push(stem(app.executable))
    if (platform === 'linux') {
      try {
        const real = realpathSync(app.executable)
        // What the script runs may be the host of this app, such as python3, which runs others too.
        names.push(basename(real), ...startedBy(real).filter(name => !HOSTS.test(name)))
      } catch (error) {
        // Gone or a dangling link: the name the menu gives stays.
        void error
      }
    }
  }
  // Started without arguments, a host is the app itself, such as a terminal; with them, it runs another one.
  const own = names.filter(name => name !== '' && (app.launch.length <= 1 || !HOSTS.test(name)))
  return [...new Set([...own, ...windowClass === undefined || windowClass === '' ? [] : [windowClass]].map(name => name.toLowerCase()))]
}

/** What tells one installed app from another. */
type Program = Pick<InstalledApp, 'executable' | 'packageId' | 'kind' | 'launch'>

/**
 * Whether two entries of the installed-app list are the same program, such as a browser and a shortcut to one of its
 * profiles.
 * @param one - an app.
 * @param other - another.
 * @returns true when they share their package or a program that is not a host of other apps; a website installed as an
 * app is only the same as itself.
 */
export function sameProgram(one: Program, other: Program): boolean {
  const site = webAppOf(one), otherSite = webAppOf(other)
  if (site !== undefined || otherSite !== undefined) return site === otherSite
  if (one.kind !== 'desktop' && one.packageId !== undefined && one.packageId === other.packageId) return true
  return one.executable !== undefined && !HOSTS.test(stem(one.executable))
    && one.executable.toLowerCase() === other.executable?.toLowerCase()
}
