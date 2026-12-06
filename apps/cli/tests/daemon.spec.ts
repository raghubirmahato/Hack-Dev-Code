import { describe, expect, it } from 'vitest'
import { daemonPlan, daemonUrlFile, DAEMON_NAME } from '../src/daemon.ts'

const launch = {
  node: 'C:\\Program Files\\nodejs\\node.exe',
  bin: 'C:\\hackdev\\bin.js',
  urlFile: 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt',
}
const posix = (path: string | undefined): string | undefined => path?.replaceAll('\\', '/')
const UNIT_PATH = '/home/me/.config/systemd/user/hackdevcode.service'

describe('daemonPlan', () => {
  it('registers a logon task on Windows that starts the Web Host without a browser, and runs it now', () => {
    const plan = daemonPlan('install', 'win32', launch, 'C:\\Users\\me')
    expect(plan?.commands).toEqual([
      {
        command: 'schtasks',
        args: [
          '/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', DAEMON_NAME, '/TR',
          '"C:\\Program Files\\nodejs\\node.exe" C:\\hackdev\\bin.js web --no-open --url-file C:\\Users\\me\\.hackdevcode\\daemon-url.txt',
        ],
      },
      { command: 'schtasks', args: ['/Run', '/TN', DAEMON_NAME] },
    ])
    expect(daemonPlan('status', 'win32', launch, '')?.commands[0]?.args).toContain('/Query')
    expect(daemonPlan('uninstall', 'win32', launch, '')?.commands.map(step => step.args[0])).toEqual(['/End', '/Delete'])
  })

  it('writes a systemd user unit on Linux and enables it, with the linger advice', () => {
    const plan = daemonPlan('install', 'linux', {
      node: '/usr/bin/node', bin: '/opt/hack dev/bin.js', urlFile: '/home/me/.hackdevcode/daemon-url.txt',
    }, '/home/me')
    expect(posix(plan?.write?.path)).toBe(UNIT_PATH)
    expect(plan?.write?.content).toContain('ExecStart=/usr/bin/node "/opt/hack dev/bin.js" web --no-open --url-file /home/me/.hackdevcode/daemon-url.txt')
    expect(plan?.write?.content).toContain('WantedBy=default.target')
    expect(plan?.commands).toEqual([
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { command: 'systemctl', args: ['--user', 'enable', '--now', 'hackdevcode.service'] },
    ])
    expect(plan?.advice).toContain('loginctl enable-linger')
    expect(posix(daemonPlan('uninstall', 'linux', launch, '/home/me')?.remove)).toBe(UNIT_PATH)
  })

  it('keeps the sign-in file under the Hack Dev Code home', () => {
    expect(posix(daemonUrlFile({}, '/home/me'))).toBe('/home/me/.hackdevcode/daemon-url.txt')
    expect(posix(daemonUrlFile({ DSH_HOME: '/data/dsh' }, '/home/me'))).toBe('/data/dsh/daemon-url.txt')
  })

  it('has no plan where no service manager is supported', () => {
    expect(daemonPlan('install', 'darwin', launch, '/Users/me')).toBeUndefined()
  })
})
