import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { appAtPath } from '../src/app-path.ts'
import { desktopApp, desktopSearchTerms } from '../src/app-discovery.ts'

const ENTRY = [
  '[Desktop Entry]', 'Type=Application', 'Name=Text Editor', 'Name[de]=Texteditor', 'Name[de_AT]=Schreiber',
  'GenericName=Editor', 'Comment=Edit files', 'Keywords=write;notes;', 'Keywords[de]=schreiben;', 'Exec=/usr/bin/editor %U',
  '[Desktop Action new]', 'Name=New Window', 'GenericName[de]=Neues Fenster',
].join('\n')

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hackdev-app-path-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('a program given by its path', () => {
  it('is an app of its own, named after its file unless a name is given', async () => {
    const root = await folder()
    const file = join(root, process.platform === 'win32' ? 'Tool Box.exe' : 'Tool Box.AppImage')
    await writeFile(file, '')
    if (process.platform !== 'win32') await chmod(file, 0o755)
    expect(await appAtPath(`"${file}" `, undefined)).toEqual({
      key: file.toLowerCase(), name: 'Tool Box', kind: 'desktop', executable: file, launch: [file], source: file,
    })
    expect((await appAtPath(file, ' My tools ')).name).toBe('My tools')
  })

  it('says what is wrong with a path that is no program', async () => {
    const root = await folder()
    const text = join(root, 'notes.txt')
    await writeFile(text, '', { mode: 0o644 })
    await expect(appAtPath('tool.exe', undefined)).rejects.toThrow('Give the full path')
    await expect(appAtPath(join(root, 'gone.exe'), undefined)).rejects.toThrow('There is no program at')
    await expect(appAtPath(root, undefined)).rejects.toThrow('There is no program at')
    await expect(appAtPath(text, undefined)).rejects.toThrow(process.platform === 'win32' ? 'Only programs that end in .exe' : 'not allowed to run')
    if (process.platform === 'win32') await expect(appAtPath('\\\\server\\share\\tool.exe', undefined)).rejects.toThrow('Give the full path')
  })
})

describe('the words a Linux app is found by', () => {
  it('has its kind, keywords and the names of the person\'s language', () => {
    expect(desktopSearchTerms(ENTRY, 'de_AT.UTF-8')).toEqual(['Schreiber', 'Editor', 'schreiben', 'write', 'notes'])
    expect(desktopSearchTerms(ENTRY, 'de_DE.UTF-8')).toContain('Texteditor')
    expect(desktopSearchTerms(ENTRY, 'C')).toEqual(['Editor', 'write', 'notes'])
    const app = desktopApp('editor.desktop', '/x/editor.desktop', ENTRY, '/usr/bin', () => true)
    // The name tools and saved settings use stays the untranslated one.
    expect(app).toMatchObject({ name: 'Text Editor', description: 'Edit files' })
    expect(app?.searchTerms).toContain('notes')
  })
})
