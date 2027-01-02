import { describe, expect, it } from 'vitest'
import { installationDirectoryEnvironment } from '../src/installation-directory.ts'

describe('Desktop installation directory', () => {
  it('names the executable directory of the installed Windows application', () => {
    expect(installationDirectoryEnvironment('win32', true, 'D:\\Hack Dev Code\\Hack Dev Code.exe'))
      .toEqual({ DSH_DESKTOP_INSTALLATION_DIRECTORY: 'D:\\Hack Dev Code' })
  })

  it.each([
    ['a Windows development run', 'win32', false, 'C:\\repo\\node_modules\\electron\\dist\\electron.exe'],
    ['the installed macOS application', 'darwin', true, '/Applications/Hack Dev Code.app/Contents/MacOS/Hack Dev Code'],
    ['the installed Linux application', 'linux', true, '/opt/Hack Dev Code/hack-dev-code'],
  ] as const)('names no directory for %s', (_case, platform, packaged, executable) => {
    expect(installationDirectoryEnvironment(platform, packaged, executable)).toEqual({})
  })
})
