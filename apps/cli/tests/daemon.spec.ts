import { describe, expect, it } from 'vitest'
import { DAEMON_NAME, daemonEnv, daemonPlan, daemonUrlFile } from '../src/daemon.ts'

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

const STANDBY = 'while ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 3080) { Start-Sleep -Seconds 15 }; '
const RESTART_TAIL = 'if ($LASTEXITCODE -eq 0) { break }; if (((Get-Date) - $started).TotalSeconds -gt 600) { $delay = 10; $failures = 0 }; $failures++; if ($failures -ge 10) { break }; Start-Sleep -Seconds $delay; $delay = [Math]::Min($delay * 2, 300) }\r\n'

describe('daemonPlan', () => {
  it('stops restarting a crash-looping Host on Linux and doubles the wait between restarts', () => {
    const unit = daemonPlan('install', 'linux', launch, '/home/me')?.write?.content ?? ''
    expect(unit).toContain('StartLimitIntervalSec=3600')
    expect(unit).toContain('StartLimitBurst=10')
    expect(unit).toContain('RestartMaxDelaySec=300')
  })

  it('gives macOS and Linux services the installing shell\'s PATH, and Windows none', () => {
    expect(daemonEnv('darwin', { PATH: '/opt/homebrew/bin:/usr/bin' })).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin' })
    expect(daemonEnv('linux', { PATH: '/home/me/.local/bin:/usr/bin', ELECTRON_RUN_AS_NODE: '1' }))
      .toEqual({ PATH: '/home/me/.local/bin:/usr/bin', ELECTRON_RUN_AS_NODE: '1' })
    expect(daemonEnv('win32', { PATH: 'C:\\Windows' })).toBeUndefined()
    // A Host installed for another home must not start on the usual one.
    expect(daemonEnv('win32', { HACKDEVCODE_HOME: 'D:\\hdc', DSH_HOME: ' ' })).toEqual({ HACKDEVCODE_HOME: 'D:\\hdc' })
  })

  it('adds a hidden login entry to the user\'s Run key on Windows that runs the Web Host without a browser, and starts it now', () => {
    const plan = daemonPlan('install', 'win32', launch, 'C:\\Users\\me')
    expect(plan?.write).toEqual({
      path: 'C:\\Users\\me\\.hackdevcode\\daemon-host.ps1',
      content: '$delay = 10; $failures = 0; while ($true) { ' + STANDBY + "$started = Get-Date; & 'C:\\Program Files\\nodejs\\node.exe' 'C:\\hackdev\\bin.js' 'web' '--no-open' '--url-file' "
        + "'C:\\Users\\me\\.hackdevcode\\daemon-url.txt' '--unattended-preset' 'unattended-safe'; "
        + RESTART_TAIL,
    })
    expect(plan?.commands[0]).toEqual({
      command: 'reg',
      args: ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', DAEMON_NAME, '/t', 'REG_SZ', '/d',
        'conhost.exe --headless powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass '
        + '-File C:\\Users\\me\\.hackdevcode\\daemon-host.ps1', '/f'],
    })
    const startNow = plan?.commands[1]
    expect(startNow?.command).toBe('powershell.exe')
    // One pre-quoted argument string, so a profile path with a space survives Windows PowerShell's joining.
    expect(startNow?.args.at(-1)).toBe('Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '
      + "'-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\\Users\\me\\.hackdevcode\\daemon-host.ps1'")
    expect(daemonPlan('start', 'win32', launch, 'C:\\Users\\me')?.commands).toEqual([startNow])
  })

  it('starts the Desktop-installed command in Node mode with its own flags', () => {
    const plan = daemonPlan('install', 'win32', desktopLaunch, 'C:\\Users\\me')
    expect(plan?.write?.content).toBe(
      "$env:ELECTRON_RUN_AS_NODE='1'; $delay = 10; $failures = 0; while ($true) { " + STANDBY + "$started = Get-Date; & 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\Hack Dev Code.exe' "
      + "'--expose-internals' 'C:\\Users\\me\\AppData\\Local\\Programs\\Hack Dev Code\\resources\\app.asar\\dsh\\cli.js' "
      + "'web' '--no-open' '--url-file' 'C:\\Users\\me\\.hackdevcode\\daemon-url.txt' '--unattended-preset' 'unattended-safe'; "
      + RESTART_TAIL,
    )
  })

  it('ends the Host itself when stopping or uninstalling on Windows', () => {
    const stop = daemonPlan('stop', 'win32', launch, '')?.commands
    expect(stop?.map(step => step.command)).toEqual(['powershell.exe'])
    // Paths are matched literally, so brackets in them are not read as wildcards.
    expect(stop?.[0]?.args.at(-1)).toContain("-like ('*--url-file*' + [System.Management.Automation.WildcardPattern]::Escape('C:\\Users\\me\\.hackdevcode\\daemon-url.txt') + '*')")
    // The restart loop is ended first, so it cannot start the Host again.
    const stopScript = stop?.[0]?.args.at(-1) ?? ''
    expect(stopScript.indexOf("-like ('*-File*' + [System.Management.Automation.WildcardPattern]::Escape('C:\\Users\\me\\.hackdevcode\\daemon-host.ps1')"))
      .toBeLessThan(stopScript.indexOf('*--url-file*'))
    expect(stopScript.indexOf('*-File*')).toBeGreaterThanOrEqual(0)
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
    expect(posix(daemonUrlFile({ DSH_HOME: '/data/dsh', HACKDEVCODE_HOME: '/data/hdc' }, '/home/me'))).toBe('/data/hdc/daemon-url.txt')
  })

  it('applies the chosen preset to the runs the daemon starts', () => {
    expect(daemonPlan('install', 'win32', { ...launch, preset: 'danger-full-access' }, 'C:\\Users\\me')?.write?.content)
      .toContain("'--unattended-preset' 'danger-full-access'")
  })

  it('installs a macOS LaunchAgent that starts at login and restarts after a crash', () => {
    const mac = { node: '/usr/local/bin/node', bin: '/opt/hackdev/cli.js', urlFile: '/Users/me/.hackdevcode/daemon-url.txt' }
    const plan = daemonPlan('install', 'darwin', mac, '/Users/me')
    expect(posix(plan?.write?.path)).toBe('/Users/me/Library/LaunchAgents/com.hackdevcode.webhost.plist')
    const plist = plan?.write?.content ?? ''
    expect(plist).toContain('<key>RunAtLoad</key><true/>')
    expect(plist).toContain('<dict><key>SuccessfulExit</key><false/></dict>')
    expect(plist).toContain('<string>--unattended-preset</string>')
    expect(plist).toContain('<string>/opt/hackdev/cli.js</string>')
    expect(plan?.commands.map(step => [step.command, ...step.args.slice(0, 2), step.mayFail ?? false]))
      .toEqual([['launchctl', 'unload', plan?.write?.path, true], ['launchctl', 'load', '-w', false]])
    expect(daemonPlan('stop', 'darwin', mac, '/Users/me')?.commands[0]?.args[0]).toBe('unload')
    expect(posix(daemonPlan('uninstall', 'darwin', mac, '/Users/me')?.remove)).toBe('/Users/me/Library/LaunchAgents/com.hackdevcode.webhost.plist')
  })

  it('has no plan where no service manager is supported', () => {
    expect(daemonPlan('install', 'freebsd', launch, '/home/me')).toBeUndefined()
  })
})
