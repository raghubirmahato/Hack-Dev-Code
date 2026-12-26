import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { programNames, sameProgram } from '../src/app-programs.ts'
import type { InstalledApp } from '../src/app-discovery.ts'

const app = (over: Partial<InstalledApp>): InstalledApp => ({ key: 'k', name: 'App', kind: 'desktop', launch: [], source: 'test', ...over })

describe('the programs of an app', () => {
  it('are its own file on Windows, and nothing for a program that runs other apps', () => {
    expect(programNames(app({ executable: 'C:\\Program Files\\Bank\\BankApp.exe' }), undefined, 'win32')).toEqual(['bankapp'])
    const cmd = 'C:\\Windows\\System32\\cmd.exe'
    expect(programNames(app({ executable: cmd, launch: [cmd, '/k', 'nodevars.bat'] }), undefined, 'win32')).toEqual([])
    // Without arguments it is the app itself.
    expect(programNames(app({ executable: cmd, launch: [cmd] }), undefined, 'win32')).toEqual(['cmd'])
    const site = ['C:\\Chrome\\chrome_proxy.exe', '--profile-directory=Default', '--app-id=abc']
    expect(programNames(app({ executable: site[0], launch: site }), undefined, 'win32')).toEqual([])
    expect(programNames(app({}), undefined, 'win32')).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('are what a starter script runs in the end, and the window class of the menu entry', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'hackdev-programs-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await mkdir(join(root, 'chrome'))
    const starter = join(root, 'chrome', 'google-chrome')
    await writeFile(starter, '#!/bin/bash\nHERE="$(dirname "$0")"\nexec < /dev/null\nexec -a "$0" "$HERE/chrome" "$@"\n')
    await chmod(starter, 0o755)
    await symlink(starter, join(root, 'google-chrome-stable'))
    expect(programNames(app({ executable: join(root, 'google-chrome-stable') }), 'Google-chrome', 'linux')).toEqual(['google-chrome-stable', 'google-chrome', 'chrome'])
    const python = join(root, 'notes')
    await writeFile(python, '#!/bin/sh\nexec /usr/bin/python3 /usr/share/notes/notes.py "$@"\n')
    expect(programNames(app({ executable: python, launch: [python] }), undefined, 'linux')).not.toContain('python3')
    expect(programNames(app({ executable: '/no/such/libreoffice', launch: ['/no/such/libreoffice', '--writer'] }), 'libreoffice-writer', 'linux')).toEqual(['libreoffice-writer'])
  })

  it('are the same for two shortcuts to one program, but not for two apps of one host', () => {
    expect(sameProgram(app({ executable: 'C:\\Chrome\\chrome.exe' }), app({ executable: 'c:\\chrome\\Chrome.exe' }))).toBe(true)
    expect(sameProgram(app({ executable: 'C:\\Windows\\cmd.exe' }), app({ executable: 'C:\\Windows\\cmd.exe' }))).toBe(false)
    expect(sameProgram(app({ kind: 'store', packageId: 'A!App' }), app({ kind: 'store', packageId: 'A!App' }))).toBe(true)
    const site = (id: string) => app({ executable: 'C:\\Chrome\\chrome.exe', launch: ['chrome.exe', `--app-id=${id}`] })
    expect(sameProgram(site('a'), site('b'))).toBe(false)
    expect(sameProgram(site('a'), site('a'))).toBe(true)
    expect(sameProgram(site('a'), app({ executable: 'C:\\Chrome\\chrome.exe', launch: ['chrome.exe'] }))).toBe(false)
  })
})
