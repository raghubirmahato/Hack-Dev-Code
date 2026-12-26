/**
 * Apps the installed-app list does not have: a portable program, an AppImage or a script of one's own, given by path.
 */

import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, normalize } from 'node:path'
import { desktopApp } from './app-discovery.ts'
import type { InstalledApp } from './app-discovery.ts'
import { McpDirectoryError } from './errors.ts'

/**
 * Read a program the person names by its path as an installed app.
 * @param typed - the absolute path, with or without the quotes a file manager copies around it.
 * @param title - the name to show; made from the file name when unset.
 * @param platform - the operating system.
 * @returns the app, whose key is its path.
 * @throws McpDirectoryError `MCP_DIRECTORY_INVALID_ARGUMENT` saying what is wrong with the path.
 */
export async function appAtPath(
  typed: string, title: string | undefined, platform: NodeJS.Platform = process.platform,
): Promise<InstalledApp> {
  const refuse = (reason: string): never => { throw new McpDirectoryError(reason, 'MCP_DIRECTORY_INVALID_ARGUMENT') }
  const path = normalize(typed.trim().replace(/^"(.*)"$/u, '$1'))
  if (!isAbsolute(path) || (platform === 'win32' && !/^[a-z]:\\/iu.test(path))) {
    refuse(platform === 'win32'
      ? 'Give the full path of a program on this computer, such as C:\\Tools\\App\\app.exe.'
      : 'Give the full path of a program on this computer, such as /home/me/Apps/app.AppImage.')
  }
  const found = await stat(path).catch(() => undefined)
  if (found?.isFile() !== true) refuse(`There is no program at ${path}.`)
  const extension = extname(path).toLowerCase()
  const name = title?.trim() || basename(path, extname(path))
  if (platform === 'win32') {
    if (extension !== '.exe') refuse('Only programs that end in .exe can be added. For a shortcut, give the path of the program it opens.')
  } else if (extension === '.desktop') {
    const app = desktopApp(basename(path), path, await readFile(path, 'utf8'), process.env['PATH'] ?? '/usr/bin:/bin')
    if (app === undefined) return refuse(`${path} does not start an app.`)
    return { ...app, key: path.toLowerCase(), name: title?.trim() || app.name }
  } else {
    const runs = await access(path, constants.X_OK).then(() => true, () => false)
    if (!runs) refuse(`${path} is not allowed to run as a program. Allow it in its file properties first.`)
  }
  return { key: path.toLowerCase(), name, kind: 'desktop', executable: path, launch: [path], source: path }
}
