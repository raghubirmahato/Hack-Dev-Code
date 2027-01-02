import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { askedSaveFolder, giveName } from '../src/save-folder.ts'

let root = '', data = '', home = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hackdev-save-'))
  data = join(root, 'chrome')
  home = join(root, 'home')
  for (const folder of [join(data, 'Default'), join(data, 'Profile 2'), join(home, 'Downloads'), join(root, 'chosen')]) await mkdir(folder, { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

const settings = (profile: string, download: object) => writeFile(join(data, profile, 'Preferences'), JSON.stringify({ download }))

it('leaves a Chrome alone that does not ask, or whose settings cannot be read', async () => {
  expect(await askedSaveFolder(data, home)).toBeUndefined()
  await settings('Default', { prompt_for_download: false, default_directory: join(root, 'chosen') })
  expect(await askedSaveFolder(data, home)).toBeUndefined()
  await writeFile(join(data, 'Default', 'Preferences'), '{')
  expect(await askedSaveFolder(data, home)).toBeUndefined()
})

it('uses the folder of the profile in use, or the download folder of the account', async () => {
  await writeFile(join(data, 'Local State'), JSON.stringify({ profile: { last_used: 'Profile 2' } }))
  await settings('Profile 2', { prompt_for_download: true, default_directory: join(root, 'chosen') })
  expect(await askedSaveFolder(data, home)).toBe(join(root, 'chosen'))
  await settings('Profile 2', { prompt_for_download: true, default_directory: join(root, 'gone') })
  expect(await askedSaveFolder(data, home)).toBe(join(home, 'Downloads'))
})

it.runIf(process.platform === 'linux')('follows a translated download folder', async () => {
  await mkdir(join(home, '.config'))
  await mkdir(join(home, 'Prenosy'))
  await writeFile(join(home, '.config', 'user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Prenosy"\n')
  await settings('Default', { prompt_for_download: true })
  expect(await askedSaveFolder(data, home)).toBe(join(home, 'Prenosy'))
})

it('names a file without replacing another and without leaving its folder', async () => {
  const folder = join(root, 'chosen')
  await writeFile(join(folder, 'report.pdf'), 'old')
  for (const [id, name, expected] of [['a', 'report.pdf', 'report (1).pdf'], ['b', 'report.pdf', 'report (2).pdf'], ['c', '../../x.txt', 'x.txt']] as const) {
    await writeFile(join(folder, id), id)
    expect(await giveName(join(folder, id), name)).toBe(join(folder, expected))
  }
  expect((await readdir(folder)).sort()).toEqual(['report (1).pdf', 'report (2).pdf', 'report.pdf', 'x.txt'])
  expect(await readFile(join(folder, 'report.pdf'), 'utf8')).toBe('old')
  expect(await giveName(join(folder, 'missing'), 'y.txt')).toBe(join(folder, 'missing'))
})
