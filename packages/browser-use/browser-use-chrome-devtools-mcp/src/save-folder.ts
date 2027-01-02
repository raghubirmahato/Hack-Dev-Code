/**
 * Downloads without the "Save as" window. Chrome can be set to ask where each file goes. Nobody answers that window
 * while an agent works alone, so a file the agent downloads goes straight to the person's download folder instead. Their
 * setting itself is never changed.
 * @module @hackdevcode/dsh-browser-use-chrome-devtools-mcp/save-folder
 */
import { constants } from 'node:fs'
import { copyFile, link, readFile, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse } from 'node:path'

interface ProfilePreferences {
  readonly download?: { readonly prompt_for_download?: unknown; readonly default_directory?: unknown }
}

const isFolder = (path: string): Promise<boolean> => stat(path).then(found => found.isDirectory(), () => false)

/** The download folder of this account, which has a translated name on many Linux desktops. */
async function accountFolder(home: string): Promise<string> {
  const settings = process.platform === 'linux'
    ? await readFile(join(home, '.config', 'user-dirs.dirs'), 'utf8').catch(() => '')
    : ''
  const named = /^XDG_DOWNLOAD_DIR="(.*)"$/mu.exec(settings)?.[1]?.replace(/^\$HOME/u, home)
  return named !== undefined && isAbsolute(named) ? named : join(home, 'Downloads')
}

/**
 * The folder for downloads of a Chrome that is set to ask where each file goes.
 * @param userDataDir - Chrome's user data folder; only its two download settings are used.
 * @param home - test seam: the home folder.
 * @returns the folder, or undefined when Chrome does not ask, so that it saves the files itself.
 */
export async function askedSaveFolder(userDataDir: string, home: string = homedir()): Promise<string | undefined> {
  const json = async (...path: string[]): Promise<unknown> => JSON.parse(await readFile(join(userDataDir, ...path), 'utf8'))
  const state = await json('Local State').catch(() => undefined) as
    { readonly profile?: { readonly last_used?: unknown; readonly last_active_profiles?: unknown } } | undefined
  const active = state?.profile?.last_active_profiles
  const names = [state?.profile?.last_used, ...Array.isArray(active) ? active as unknown[] : [], 'Default']
    .filter((name): name is string => typeof name === 'string' && name !== '')
  for (const name of new Set(names)) {
    const download = (await json(name, 'Preferences').catch(() => undefined) as ProfilePreferences | undefined)?.download
    if (download?.prompt_for_download !== true) continue
    const chosen = download.default_directory
    const folder = typeof chosen === 'string' && isAbsolute(chosen) && await isFolder(chosen) ? chosen : await accountFolder(home)
    return await isFolder(folder) ? folder : undefined
  }
  return undefined
}

/**
 * Give a file that arrived under its download id its real name, beside what is there already and never over it.
 * @param file - where Chrome put it.
 * @param name - the name Chrome suggested, which has no folder in it.
 * @returns the new path, or the old one when it could not be renamed.
 */
export async function giveName(file: string, name: string): Promise<string> {
  const folder = parse(file).dir
  const { name: stem, ext } = parse(parse(name).base || 'download')
  for (let copy = 0; copy < 1000; copy++) {
    const target = join(folder, `${stem}${copy === 0 ? '' : ` (${String(copy)})`}${ext}`)
    try {
      // A link fails when the name is taken, where a rename would replace the file; some drives know no links.
      await link(file, target).catch(async (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
        await copyFile(file, target, constants.COPYFILE_EXCL)
      })
      await rm(file, { force: true }).catch(() => {})
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return file
    }
  }
  return file
}
