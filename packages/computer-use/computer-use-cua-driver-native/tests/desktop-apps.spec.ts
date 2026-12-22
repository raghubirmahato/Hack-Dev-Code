import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { desktopApps, matchApps, parseDesktopEntry } from '../src/desktop-apps.ts'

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

  it('lets an entry of the person replace the shared one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hackdev-apps-'))
    try {
      for (const [folder, name] of [['mine', 'My editor'], ['shared', 'Editor']] as const) {
        await mkdir(join(root, folder, 'applications'), { recursive: true })
        await writeFile(join(root, folder, 'applications', 'editor.desktop'), entry(name))
      }
      // On Windows a drive letter's colon would split the list, so the folder is given as the home one there.
      const env = { XDG_DATA_HOME: join(root, 'mine'), XDG_DATA_DIRS: process.platform === 'win32' ? 'none' : join(root, 'shared') }
      expect(await desktopApps(env)).toEqual([{ id: 'editor', name: 'My editor', genericName: '' }])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
