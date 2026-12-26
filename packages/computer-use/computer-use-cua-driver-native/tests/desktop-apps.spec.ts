import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { desktopApps, matchApps, parseDesktopEntry, sharedDataDirs, similarApps } from '../src/desktop-apps.ts'

const entry = (name: string, extra = ''): string => `# comment\n[Desktop Entry]\nType=Application\nName=${name}\nName[ne]=other\n${extra}\n[Desktop Action new]\nName=New Window\n`

describe('apps by the name in the app menu', () => {
  it('reads an entry and skips what the menu hides', () => {
    expect(parseDesktopEntry('org.gnome.Calculator', entry('Calculator', 'GenericName=Desk calculator')))
      .toEqual({ id: 'org.gnome.Calculator', name: 'Calculator', genericName: 'Desk calculator' })
    expect(parseDesktopEntry('x', entry('Hidden one', 'NoDisplay=true'))).toBeUndefined()
    expect(parseDesktopEntry('x', '[Desktop Entry]\nType=Link\nName=Site\n')).toBeUndefined()
    expect(parseDesktopEntry('x', '')).toBeUndefined()
  })

  it('finds the best fit and reports every candidate of an unclear name', () => {
    const apps = ['Text Editor', 'Terminal', 'Terminal Preferences', 'QTerminal'].map((name, at) => ({ id: `app${String(at)}`, name, genericName: '' }))
    expect(matchApps(apps, 'terminal').map(app => app.name)).toEqual(['Terminal'])
    expect(matchApps(apps, 'editor text').map(app => app.name)).toEqual(['Text Editor'])
    expect(matchApps(apps, 'term').map(app => app.name)).toEqual(['Terminal', 'Terminal Preferences'])
    expect(matchApps(apps, 'photoshop')).toEqual([])
    expect(matchApps(apps, ' ')).toEqual([])
  })

  it('looks where Flatpak and Snap put their entries, also when nobody says so', () => {
    const usual = sharedDataDirs({})
    expect(usual).toMatch(/^\/usr\/local\/share:\/usr\/share:.*flatpak/u)
    expect(usual).toMatch(/:\/var\/lib\/flatpak\/exports\/share:\/var\/lib\/snapd\/desktop$/u)
    const all = sharedDataDirs({ XDG_DATA_DIRS: '/opt/share:/var/lib/snapd/desktop' })
    expect(all.startsWith('/opt/share:/var/lib/snapd/desktop:')).toBe(true)
    expect(all.split(':').filter(folder => folder === '/var/lib/snapd/desktop')).toHaveLength(1)
  })

  it('knows an app of Kali by its own name too, and suggests apps that share a telling word', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hackdev-apps-'))
    try {
      const folder = join(root, 'applications')
      await mkdir(folder)
      await writeFile(join(folder, 'sqlitebrowser.desktop'), entry('sqlitebrowser'))
      await writeFile(join(folder, 'sqlitebrowser.desktop.disabled-by-kali-menu'), entry('DB Browser for SQLite'))
      const apps = (await desktopApps({ XDG_DATA_HOME: root, XDG_DATA_DIRS: 'none' })).filter(app => app.id === 'sqlitebrowser')
      expect(apps).toEqual([{ id: 'sqlitebrowser', name: 'sqlitebrowser', genericName: '', ownName: 'DB Browser for SQLite' }])
      expect(matchApps(apps, 'db browser for sqlite')).toEqual(apps)
      expect(matchApps(apps, 'SQLite Database Editor')).toEqual([])
      expect(similarApps(apps, 'SQLite Database Editor')).toEqual(apps)
      expect(similarApps(apps, 'Paint')).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('lets an entry of the person replace the shared one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hackdev-apps-'))
    try {
      for (const [folder, name] of [['mine', 'My editor'], ['shared', 'Editor']] as const) {
        await mkdir(join(root, folder, 'applications'), { recursive: true })
        await writeFile(join(root, folder, 'applications', 'editor.desktop'), entry(name))
      }
      // On Windows a drive letter's colon would split the list, so the folder is given as the home one there.
      const env = { XDG_DATA_HOME: join(root, 'mine'), XDG_DATA_DIRS: process.platform === 'win32' ? 'none' : join(root, 'shared') }
      await mkdir(join(root, 'mine', 'applications', 'kde'))
      await writeFile(join(root, 'mine', 'applications', 'kde', 'viewer.desktop'), entry('Viewer'))
      const mine = (await desktopApps(env)).filter(app => app.id === 'editor' || app.id === 'kde-viewer')
      expect(mine).toEqual([{ id: 'editor', name: 'My editor', genericName: '' }, { id: 'kde-viewer', name: 'Viewer', genericName: '' }])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
