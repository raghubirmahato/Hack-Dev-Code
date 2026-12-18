/** Native command-management states. */

import { expect, it } from 'vitest'
import { en } from '../src/locale.ts'
import { presentCommandManagement } from '../src/command-management.ts'

it('shows installation, repair/removal and shadowed command locations', () => {
  const messages = en
  const destination = '/usr/local/bin/hackdev'
  const missing = presentCommandManagement({ managed: false, available: false, destination }, messages, 'darwin')
  expect(missing.buttons).toEqual([messages.cliCommandInstall, messages.cancel])
  expect(missing.cancelId).toBe(1)
  const installed = presentCommandManagement({ managed: true, available: true, destination, activeCommand: destination }, messages, 'darwin')
  expect(installed.buttons).toEqual([messages.cliCommandClose, messages.cliCommandRepair, messages.cliCommandRemove])
  expect(installed.cancelId).toBe(0)
  const shadowed = presentCommandManagement({ managed: true, available: true, destination, activeCommand: '/opt/homebrew/bin/hackdev' }, messages, 'darwin')
  expect(shadowed.type).toBe('warning')
  expect(shadowed.detail).toContain('/opt/homebrew/bin/hackdev')
  expect(shadowed.detail).toContain(messages.cliCommandShadowed)
  const unknown = presentCommandManagement({ managed: false, available: false, destination, selectionUnknown: true }, messages, 'darwin')
  expect(unknown.detail).toContain(messages.cliCommandSelectionUnknown)
})

it.each([
  ['darwin', 'en-US'],
  ['linux', 'en-US'],
  ['win32', 'en-US'],
] as const)('records command status on %s in %s', async (platform, language) => {
  const messages = en
  const destination = {
    darwin: '/usr/local/bin/hackdev',
    linux: '/home/user/.local/bin/hackdev',
    win32: 'C:\\Users\\user\\AppData\\Local\\Programs\\Hack Dev Code\\resources\\runtime\\cli\\bin\\hackdev.cmd',
  }[platform]
  const other = platform === 'win32' ? 'C:\\Program Files\\nodejs\\hackdev.cmd' : '/opt/homebrew/bin/hackdev'
  const image = platform === 'linux' ? { appImage: '/home/\u6d4b\u8bd5/Downloads/$& beta.AppImage' } : {}
  const states = [
    { managed: false, available: false, destination },
    { managed: true, available: true, destination, activeCommand: destination },
    { managed: true, available: false, destination },
    { managed: true, available: true, destination, activeCommand: other },
    { managed: false, available: false, destination, selectionUnknown: true },
  ]
  await expect(JSON.stringify({
    dialogs: states.map(state => presentCommandManagement({ ...state, ...image }, messages, platform)),
  }, null, 2) + '\n').toMatchFileSnapshot(`./expected/command-management-${platform}-${language}.json`)
})
