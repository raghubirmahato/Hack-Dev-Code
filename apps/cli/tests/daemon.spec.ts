import { describe, expect, it } from 'vitest'
import { daemonPlan, daemonUrlFile, DAEMON_NAME } from '../src/daemon.ts'

const launch = {
  node: 'C:\\Program Files\\nodejs\\node.exe',
  bin: 'C:\\hackdev\\bin.js',
  urlFile: 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt',
}
/** The command installed with Desktop: the Desktop executable in Node mode. */
const desktopLaunch = {
  node: 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\Hack Dev Code.exe',
  nodeArgs: ['--expose-internals'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
  bin: 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\resources\\app.asar\\dsh\\cli.js',
  urlFile: 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt',
}
const posix = (path: string | undefined): string | undefined => path?.replaceAll('\\', '/')
const UNIT_PATH = '/home/me/.config/systemd/user/hackdevcode.service'

describe('daemonPlan', () => {
  it('registers a hidden logon task on Windows that runs the Web Host without a browser, and runs it now', () => {
    const plan = daemonPlan('install', 'win32', launch, 'C:\\Users\\me')
    const create = plan?.commands[0]
    expect(create?.command).toBe('schtasks')
    expect(create?.args.slice(0, 9)).toEqual(['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', DAEMON_NAME, '/TR'])
    expect(create?.args[9]).toBe('powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass '
      + '-File C:\\Users\\me\\.hackdevcode\\daemon-host.ps1')
    expect(plan?.write).toEqual({
      path: 'C:\\Users\\me\\.hackdevcode\\daemon-host.ps1',
      content: "& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\hackdev\\bin.js' 'web' '--no-open' '--url-file' "
        + "'C:\\Users\\me\\.hackdevcode\\daemon-url.txt'; exit $LASTEXITCODE\r\n",
    })
    expect(plan?.commands[1]).toEqual({ command: 'schtasks', args: ['/Run', '/TN', DAEMON_NAME] })
  })

  it('starts the Desktop-installed command in Node mode with its own flags, within the task line limit', () => {
    const plan = daemonPlan('install', 'win32', desktopLaunch, 'C:\\Users\\me')
    expect(plan?.write?.content).toBe(
      "$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\Hack Dev Code.exe' "
      + "'--expose-internals' 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\resources\\app.asar\\dsh\\cli.js' "
      + "'web' '--no-open' '--url-file' 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt'; exit $LASTEXITCODE\r\n",
    )
    // schtasks refuses a task line longer than 261 characters.
    expect(plan?.commands[0]?.args[9]?.length).toBeLessThanOrEqual(261)
  })

  it('ends the Host itself when stopping or uninstalling on Windows', () => {
    const stop = daemonPlan('stop', 'win32', launch, '')?.commands
    expect(stop?.map(step => step.command)).toEqual(['schtasks', 'powershell.exe'])
    expect(stop?.[1]?.args.at(-1)).toContain("-like '*--url-file*C:\\Users\\me\\.hackdevcode\\daemon-url.txt*'")
    const uninstall = daemonPlan('uninstall', 'win32', launch, '')?.commands
    expect(uninstall?.map(step => step.args[0])).toEqual(['/End', '-NoProfile', '/Delete'])
    expect(daemonPlan('uninstall', 'win32', launch, '')?.remove).toBe('C:\\Users\\me\\.hackdevcode\\daemon-host.ps1')
    expect(daemonPlan('status', 'win32', launch, '')?.commands[0]?.args).toContain('/Query')
  })

  it('writes a systemd user unit on Linux and enables it, with the linger advice', () => {
    const plan = daemonPlan('install', 'linux', {
      node: '/usr/bin/node', bin: '/opt/hack dev/bin.js', urlFile: '/home/me/.hackdevcode/daemon-url.txt',
    }, '/home/me')
    expect(posix(plan?.write?.path)).toBe(UNIT_PATH)
    expect(plan?.write?.content).toContain('ExecStart=/usr/bin/node "/opt/hack dev/bin.js" web --no-open --url-file /home/me/.hackdevcode/daemon-url.txt')
    expect(plan?.write?.content).not.toContain('Environment=')
    expect(plan?.write?.content).toContain('WantedBy=default.target')
    expect(plan?.commands).toEqual([
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { command: 'systemctl', args: ['--user', 'enable', '--now', 'hackdevcode.service'] },
    ])
    expect(plan?.advice).toContain('loginctl enable-linger')
    expect(posix(daemonPlan('uninstall', 'linux', launch, '/home/me')?.remove)).toBe(UNIT_PATH)
  })

  it('carries the runtime environment into the Linux unit', () => {
    const unit = daemonPlan('install', 'linux', {
      node: '/opt/hackdev/hackdev', nodeArgs: ['--expose-internals'], env: { ELECTRON_RUN_AS_NODE: '1' },
      bin: '/opt/hackdev/cli.js', urlFile: '/home/me/.hackdevcode/daemon-url.txt',
    }, '/home/me')?.write?.content
    expect(unit).toContain('Environment=ELECTRON_RUN_AS_NODE=1')
    expect(unit).toContain('ExecStart=/opt/hackdev/hackdev --expose-internals /opt/hackdev/cli.js web')
  })

  it('keeps the sign-in file under the Hack Dev Code home', () => {
    expect(posix(daemonUrlFile({}, '/home/me'))).toBe('/home/me/.hackdevcode/daemon-url.txt')
    expect(posix(daemonUrlFile({ DSH_HOME: '/data/dsh' }, '/home/me'))).toBe('/data/dsh/daemon-url.txt')
  })

  it('has no plan where no service manager is supported', () => {
    expect(daemonPlan('install', 'darwin', launch, '/Users/me')).toBeUndefined()
  })
})
