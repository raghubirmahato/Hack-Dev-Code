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
  it('adds a hidden login entry to the user\'s Run key on Windows that runs the Web Host without a browser, and starts it now', () => {
    const plan = daemonPlan('install', 'win32', launch, 'C:\\Users\\me')
    expect(plan?.write).toEqual({
      path: 'C:\\Users\\me\\.hackdevcode\\daemon-host.ps1',
      content: "& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\hackdev\\bin.js' 'web' '--no-open' '--url-file' "
        + "'C:\\Users\\me\\.hackdevcode\\daemon-url.txt' '--unattended-preset' 'unattended-safe'; exit $LASTEXITCODE\r\n",
    })
    expect(plan?.commands[0]).toEqual({
      command: 'reg',
      args: ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', DAEMON_NAME, '/t', 'REG_SZ', '/d',
        'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass '
        + '-File C:\\Users\\me\\.hackdevcode\\daemon-host.ps1', '/f'],
    })
    const startNow = plan?.commands[1]
    expect(startNow?.command).toBe('powershell.exe')
    expect(startNow?.args.at(-1)).toBe('Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList @('
      + "'-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', "
      + "'C:\\Users\\me\\.hackdevcode\\daemon-host.ps1')")
    expect(daemonPlan('start', 'win32', launch, 'C:\\Users\\me')?.commands).toEqual([startNow])
  })

  it('starts the Desktop-installed command in Node mode with its own flags', () => {
    const plan = daemonPlan('install', 'win32', desktopLaunch, 'C:\\Users\\me')
    expect(plan?.write?.content).toBe(
      "$env:ELECTRON_RUN_AS_NODE='1'; & 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\Hack Dev Code.exe' "
      + "'--expose-internals' 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\resources\\app.asar\\dsh\\cli.js' "
      + "'web' '--no-open' '--url-file' 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt' '--unattended-preset' 'unattended-safe'; exit $LASTEXITCODE\r\n",
    )
  })

  it('ends the Host itself when stopping or uninstalling on Windows', () => {
    const stop = daemonPlan('stop', 'win32', launch, '')?.commands
    expect(stop?.map(step => step.command)).toEqual(['powershell.exe'])
    expect(stop?.[0]?.args.at(-1)).toContain("-like '*--url-file*C:\\Users\\me\\.hackdevcode\\daemon-url.txt*'")
    // The PowerShell that looks for the Host carries the same text in its own command line.
    expect(stop?.[0]?.args.at(-1)).toContain('$_.ProcessId -ne $PID')
    expect(daemonPlan('status', 'win32', launch, '')?.commands[0]?.args.at(-1)).toContain('$_.ProcessId -ne $PID')
    const uninstall = daemonPlan('uninstall', 'win32', launch, '')
    expect(uninstall?.commands[0]).toEqual(stop?.[0])
    expect(uninstall?.commands[1]).toEqual({
      command: 'reg', args: ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', DAEMON_NAME, '/f'],
    })
    expect(uninstall?.remove).toBe('C:\\Users\\me\\.hackdevcode\\daemon-host.ps1')
    const status = daemonPlan('status', 'win32', launch, '')?.commands[0]?.args.at(-1)
    expect(status).toContain("Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'HackDevCode'")
  })

  it('writes a systemd user unit on Linux and enables it, with the linger advice', () => {
    const plan = daemonPlan('install', 'linux', {
      node: '/usr/bin/node', bin: '/opt/hack dev/bin.js', urlFile: '/home/me/.hackdevcode/daemon-url.txt',
    }, '/home/me')
    expect(posix(plan?.write?.path)).toBe(UNIT_PATH)
    expect(plan?.write?.content).toContain(
      'ExecStart=/usr/bin/node "/opt/hack dev/bin.js" web --no-open --url-file /home/me/.hackdevcode/daemon-url.txt --unattended-preset unattended-safe',
    )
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
