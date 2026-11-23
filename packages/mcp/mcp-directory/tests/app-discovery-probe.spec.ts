import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  appId, desktopApp, innerCommand, linuxApps, mergeWindowsDiscovery, parseExec, splitWindowsArgs, WINDOWS_DISCOVERY,
} from '../src/app-discovery.ts'
import type { InstalledApp, WindowsDiscovery } from '../src/app-discovery.ts'
import {
  companionCandidates, dbusNamesFor, elevatesPrivileges, looksLikeHelp, parseHelp, probeApp, quoteForCmd, rankClis, runProbe,
  WINDOWS_REGISTRATIONS,
} from '../src/app-probe.ts'
import type { AppCli, ProbeRunner } from '../src/app-probe.ts'

describe('Windows app discovery fixes', () => {
  it('resolves Squirrel.Windows Update.exe shortcuts with --processStart and rejects bare Update.exe', () => {
    const discordDir = 'C:\\Users\\me\\AppData\\Local\\Discord'
    const discordUpdate = `${discordDir}\\Update.exe`
    const discordLatest = `${discordDir}\\app-1.0.10\\Discord.exe`
    const slackDir = 'C:\\Users\\me\\AppData\\Local\\Slack'
    const slackUpdate = `${slackDir}\\Update.exe`
    const slackExe = `${slackDir}\\app-4.38.0\\slack.exe`
    const found: WindowsDiscovery = {
      shortcuts: [
        { name: 'Discord', target: discordUpdate, args: '--processStart Discord.exe', lnk: 'discord.lnk', exists: true },
        { name: 'Slack', target: slackUpdate, args: '--processStart=slack.exe --silent', lnk: 'slack.lnk', exists: true },
        { name: 'Bare Updater', target: 'C:\\Other\\Update.exe', args: '', lnk: 'bare.lnk', exists: true },
      ],
      uninstall: [
        { name: 'Discord', version: '1.0.10', publisher: 'Discord Inc.', location: discordDir, icon: `${discordUpdate},0` },
      ],
      store: [],
    }
    const existing = new Set([discordLatest, slackExe])
    const dirs: Record<string, string[]> = {
      [discordDir]: ['app-1.0.9', 'app-1.0.10', 'Update.exe'],
      [slackDir]: ['app-4.38.0'],
    }
    const apps = mergeWindowsDiscovery(found, path => existing.has(path), dir => dirs[dir] ?? [])
    expect(apps.map(app => app.name)).toEqual(['Discord', 'Slack'])
    expect(apps[0]).toMatchObject({
      name: 'Discord',
      executable: discordLatest,
      launch: [discordUpdate, '--processStart', 'Discord.exe'],
      version: '1.0.10',
      publisher: 'Discord Inc.',
    })
    expect(apps[1]).toMatchObject({
      name: 'Slack',
      executable: slackExe,
      launch: [slackUpdate, '--processStart=slack.exe', '--silent'],
    })
  })

  it('prefers Store PublisherDisplayName, falls back to O= then CN=, and deduplicates Store vs desktop/registry', () => {
    const found: WindowsDiscovery = {
      shortcuts: [
        { name: 'Notepad', target: 'C:\\Windows\\System32\\notepad.exe', args: '', lnk: 'np.lnk', exists: true },
      ],
      uninstall: [
        { name: 'Copilot', version: '158.0', publisher: 'Microsoft', location: 'C:\\Copilot', icon: 'C:\\Copilot\\copilotapp.exe' },
        { name: 'DupTool', version: '1.0', publisher: 'Me', location: '', icon: 'C:\\Tools\\a\\dup.exe' },
        { name: 'DupTool', version: '1.0', publisher: 'Me', location: '', icon: 'C:\\Tools\\b\\dup.exe' },
      ],
      store: [
        {
          name: 'Copilot',
          appId: 'Microsoft.MicrosoftOfficeHub_8wekyb3d8bbwe!Microsoft.MicrosoftOfficeHub',
          version: '18.0',
          publisher: 'CN=Microsoft Corporation, O=Microsoft Corporation',
          publisherDisplayName: 'Microsoft Corporation',
          location: 'C:\\WindowsApps\\Hub',
          executable: 'C:\\WindowsApps\\Hub\\copilotapp_proxy.exe',
          exists: false,
        },
        {
          name: 'Notepad',
          appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App',
          version: '11.2609',
          publisher: 'CN=24634873-5A6C-44D7-B3A7-656E524F8381, O="Microsoft, Corp."',
          publisherDisplayName: 'ms-resource:PublisherDisplayName',
          location: 'C:\\WindowsApps\\Notepad',
          executable: 'C:\\WindowsApps\\Notepad\\Notepad.exe',
          exists: true,
        },
        {
          name: 'ChatGPT',
          appId: 'OpenAI.Codex_2p2nqsd0c76g0!App',
          version: '158.0',
          publisher: 'CN=A1B2C3D4-E5F6-7890-ABCD-1234567890AB',
          publisherDisplayName: 'OpenAI',
          location: 'C:\\WindowsApps\\Codex',
          executable: 'C:\\WindowsApps\\Codex\\ChatGPT.exe',
          exists: true,
        },
      ],
    }
    const existing = new Set([
      'C:\\Copilot\\copilotapp.exe',
      'C:\\Tools\\a\\dup.exe',
      'C:\\Tools\\b\\dup.exe',
      'C:\\WindowsApps\\Notepad\\Notepad.exe',
      'C:\\WindowsApps\\Codex\\ChatGPT.exe',
    ])
    const apps = mergeWindowsDiscovery(found, path => existing.has(path))
    expect(apps.map(app => app.name)).toEqual(['ChatGPT', 'Copilot', 'DupTool', 'Notepad'])
    // Copilot keeps the existing desktop exe instead of the missing Store proxy stub.
    expect(apps.find(app => app.name === 'Copilot')).toMatchObject({
      kind: 'desktop',
      executable: 'C:\\Copilot\\copilotapp.exe',
    })
    // Notepad replaces the legacy System32 alias with the canonical Store app and parses quoted O=.
    expect(apps.find(app => app.name === 'Notepad')).toMatchObject({
      kind: 'store',
      publisher: 'Microsoft, Corp.',
    })
    // ChatGPT uses PublisherDisplayName instead of raw UUID CN=.
    expect(apps.find(app => app.name === 'ChatGPT')).toMatchObject({
      kind: 'store',
      publisher: 'OpenAI',
    })
  })

  it('filters junk shortcuts, services, updaters, installers, folder openers, and static Notepad links', () => {
    const found: WindowsDiscovery = {
      shortcuts: [
        { name: 'EA app Updater', target: 'C:\\EA\\EAUpdater.exe', args: '', lnk: '1.lnk', exists: true },
        { name: 'EA Error Reporter', target: 'C:\\EA\\ErrorReporter.exe', args: '', lnk: '2.lnk', exists: true },
        { name: 'App Recovery', target: 'C:\\EA\\EALauncher.exe', args: '-recovery', lnk: '3.lnk', exists: true },
        { name: 'Repair App', target: 'C:\\Windows\\System32\\msiexec.exe', args: '/x {1}', lnk: '4.lnk', exists: true },
        { name: 'Guide', target: 'C:\\Windows\\hh.exe', args: 'guide.chm', lnk: '5.lnk', exists: true },
        {
          name: 'Install Additional Tools',
          target: 'C:\\Windows\\System32\\cmd.exe',
          args: '/d /c "C:\\Program Files\\nodejs\\install_tools.bat"',
          lnk: '6.lnk',
          exists: true,
        },
        {
          name: 'Windows Kits Folder',
          target: 'C:\\Windows\\explorer.exe',
          args: '"C:\\Program Files (x86)\\Windows Kits\\10\\"',
          lnk: '7.lnk',
          exists: true,
        },
        { name: 'Error log', target: 'C:\\Windows\\notepad.exe', args: '"C:\\db\\err.log"', lnk: '8.lnk', exists: true },
        { name: 'my.ini', target: 'C:\\Windows\\notepad.exe', args: '"C:\\db\\my.ini"', lnk: '9.lnk', exists: true },
        { name: 'Qt Maintenance', target: 'C:\\Qt\\Qt_MaintenanceTool.exe', args: '', lnk: '10.lnk', exists: true },
        { name: 'App Setup', target: 'C:\\App\\foo_setup.exe', args: '', lnk: '11.lnk', exists: true },
        { name: 'Developer Prompt', target: 'C:\\Windows\\System32\\cmd.exe', args: '/k "C:\\Dev\\env.bat"', lnk: '12.lnk', exists: true },
        { name: 'Blender 5.3', target: 'C:\\Blender\\blender-launcher.exe', args: '', lnk: '13.lnk', exists: true },
      ],
      uninstall: [
        { name: 'Armoury Crate Service', version: '1', publisher: 'ASUS', location: '', icon: 'C:\\ASUS\\ArmouryCrate.Service.exe' },
        { name: 'ASUS Framework Service', version: '1', publisher: 'ASUS', location: '', icon: 'C:\\ASUS\\asus_framework.exe' },
        { name: 'Office 2019', version: '16', publisher: 'MS', location: '', icon: 'C:\\Office\\OfficeClickToRun.exe' },
        { name: 'EnvTool', version: '2.0', publisher: 'Acme', location: '', icon: '%ProgramFiles%\\EnvTool\\envtool.exe,' },
      ],
      store: [],
    }
    const existing = new Set([
      'C:\\Blender\\blender.exe',
      'C:\\ASUS\\ArmouryCrate.Service.exe',
      'C:\\ASUS\\asus_framework.exe',
      'C:\\Office\\OfficeClickToRun.exe',
      'C:\\Program Files\\EnvTool\\envtool.exe',
    ])
    const apps = mergeWindowsDiscovery(found, path => existing.has(path), () => [], { ProgramFiles: 'C:\\Program Files' })
    expect(apps.map(app => app.name)).toEqual(['Blender 5.3', 'Developer Prompt', 'EnvTool'])
    // blender-launcher.exe resolves executable to sibling blender.exe while keeping launcher in launch.
    expect(apps[0]).toMatchObject({
      executable: 'C:\\Blender\\blender.exe',
      launch: ['C:\\Blender\\blender-launcher.exe'],
    })
    // DisplayIcon %ProgramFiles% expanded and trailing comma stripped.
    expect(apps[2]).toMatchObject({
      executable: 'C:\\Program Files\\EnvTool\\envtool.exe',
    })
  })

  it('rejects generic install roots and selects the longest matching install prefix', () => {
    const found: WindowsDiscovery = {
      shortcuts: [
        { name: 'MyApp', target: 'C:\\Program Files\\Vendor\\MyApp\\bin\\myapp.exe', args: '', lnk: 'm.lnk', exists: true },
        { name: 'Other', target: 'C:\\Program Files\\Other\\other.exe', args: '', lnk: 'o.lnk', exists: true },
      ],
      uninstall: [
        { name: 'BadRoot', version: '9.9', publisher: 'Wrong', location: 'C:\\Program Files\\', icon: '' },
        { name: 'Vendor Suite', version: '1.0', publisher: 'Vendor', location: 'C:\\Program Files\\Vendor', icon: '' },
        { name: 'Vendor MyApp', version: '2.5', publisher: 'Vendor App', location: 'C:\\Program Files\\Vendor\\MyApp', icon: '' },
      ],
      store: [],
    }
    const apps = mergeWindowsDiscovery(found, () => false)
    expect(apps.find(app => app.name === 'MyApp')).toMatchObject({ version: '2.5', publisher: 'Vendor App' })
    expect(apps.find(app => app.name === 'Other')?.version).toBeUndefined()
  })

  it('splits Windows shortcut arguments with escaped quotes, triple quotes, and cmd /k /c tails', () => {
    expect(splitWindowsArgs('--msg "say \\"hi\\"" "C:\\Dir\\\\"')).toEqual(['--msg', 'say "hi"', 'C:\\Dir\\'])
    expect(splitWindowsArgs(
      '-NoExit -Command "&{Import-Module """C:\\Program Files (x86)\\MS\\DevShell.dll"""; Enter-VsDevShell}"',
    )).toEqual([
      '-NoExit', '-Command', '&{Import-Module "C:\\Program Files (x86)\\MS\\DevShell.dll"; Enter-VsDevShell}',
    ])
    expect(splitWindowsArgs('/k C:\\Program Files\\VMware\\vctl\\env.bat')).toEqual([
      '/k', 'C:\\Program Files\\VMware\\vctl\\env.bat',
    ])
    expect(splitWindowsArgs('/d /c "C:\\Program Files\\nodejs\\install_tools.bat"')).toEqual([
      '/d', '/c', 'C:\\Program Files\\nodejs\\install_tools.bat',
    ])
    expect(splitWindowsArgs('/k "C:\\Program Files\\MariaDB\\bin\\mysql.exe" -u root -p')).toEqual([
      '/k', '"C:\\Program Files\\MariaDB\\bin\\mysql.exe" -u root -p',
    ])
  })

  it('reads PublisherDisplayName in WINDOWS_DISCOVERY and normalizes Unicode in appId', () => {
    expect(WINDOWS_DISCOVERY).toContain('PublisherDisplayName')
    expect(appId('Cr\u00e8me Br\u00fbl\u00e9e')).toBe('creme-brulee')
  })
})

describe('Linux app discovery fixes', () => {
  it('parses single quotes, unquoted backslash escapes, and %% before field codes in Exec', () => {
    expect(parseExec("/usr/share/kali-menu/exec-in-shell 'aircrack-ng --help'")).toEqual([
      '/usr/share/kali-menu/exec-in-shell', 'aircrack-ng --help',
    ])
    expect(parseExec("sh -c 'nmap -h; bash'")).toEqual(['sh', '-c', 'nmap -h; bash'])
    expect(parseExec('/opt/My\\ App/bin/tool --flag=val %F')).toEqual(['/opt/My App/bin/tool', '--flag=val'])
    expect(parseExec('app --fmt=%%f --percent=100%% --url=%u')).toEqual(['app', '--fmt=%f', '--percent=100%', '--url='])
  })

  it('unwraps top-level elevators, multi-token wrappers, --command=, and Kali helper scripts', () => {
    expect(innerCommand('gnome-terminal', ['--', 'sudo', '-u', 'root', 'arpspoof', '-h'])).toBe('arpspoof')
    expect(innerCommand('xfce4-terminal', ['--command=htop -d 10'])).toBe('htop')
    expect(innerCommand('bash', ['-c', 'nmap; bash'])).toBe('nmap')
    expect(innerCommand('kitty', ['-e', 'vim'])).toBe('vim')
    expect(innerCommand('alacritty', ['--command', 'top'])).toBe('top')
    expect(innerCommand('kgx', ['--', 'htop'])).toBe('htop')
    expect(innerCommand('dash', ['-c', 'FOO=1 exec /usr/bin/tool --arg'])).toBe('/usr/bin/tool')

    const existing = new Set([
      '/usr/bin/pkexec',
      '/usr/bin/zenmap',
      '/usr/bin/sudo',
      '/usr/sbin/gparted',
      '/usr/sbin/arping',
      '/usr/sbin/john',
      '/usr/bin/wireshark',
      '/usr/share/kali-menu/exec-in-shell',
      '/usr/share/kali-menu/helper-scripts/john.sh',
      '/usr/share/kali-menu/helper-scripts/wireshark.sh',
      '/usr/bin/ettercap-pkexec',
      '/usr/bin/ettercap',
      '/usr/bin/lonely-sudo',
    ])
    const exists = (file: string) => existing.has(file)
    const entry = (lines: string[]) => ['[Desktop Entry]', 'Type=Application', ...lines].join('\n')

    expect(desktopApp('zenmap.desktop', 'f', entry(['Name=Zenmap', 'Exec=pkexec zenmap %F']), '/usr/bin', exists))
      .toMatchObject({ executable: '/usr/bin/zenmap', launch: ['/usr/bin/pkexec', 'zenmap'] })

    expect(desktopApp('gparted.desktop', 'f', entry(['Name=GParted', 'Exec=sudo -u root gparted']), '/usr/bin', exists))
      .toMatchObject({ executable: '/usr/sbin/gparted', launch: ['/usr/bin/sudo', '-u', 'root', 'gparted'] })

    // /usr/sbin fallback resolves bare arping even when PATH omits /usr/sbin.
    expect(desktopApp('kali-arping.desktop', 'f', entry([
      'Name=arping', 'Exec=/usr/share/kali-menu/exec-in-shell "arping --help"',
    ]), '/usr/bin', exists)).toMatchObject({ executable: '/usr/sbin/arping' })

    // Kali helper scripts resolve to real binaries so probe does not run john.sh or wireshark.sh (pkexec).
    expect(desktopApp('kali-john.desktop', 'f', entry([
      'Name=john', 'Exec=/usr/share/kali-menu/exec-in-shell "/usr/share/kali-menu/helper-scripts/john.sh"',
    ]), '/usr/bin', exists)).toMatchObject({ executable: '/usr/sbin/john' })

    expect(desktopApp('org.wireshark.Wireshark.desktop', 'f', entry([
      'Name=Wireshark', 'Exec=/usr/share/kali-menu/helper-scripts/wireshark.sh %f',
    ]), '/usr/bin', exists)).toMatchObject({ executable: '/usr/bin/wireshark' })

    // A -pkexec wrapper is probed through the command it elevates, and still launches through the wrapper.
    expect(desktopApp('ettercap.desktop', 'f', entry(['Name=Ettercap', 'Exec=ettercap-pkexec -G']), '/usr/bin', exists))
      .toMatchObject({ executable: '/usr/bin/ettercap', launch: ['/usr/bin/ettercap-pkexec', '-G'] })
    // Without the inner command, the wrapper stays the executable; the probe then refuses to start it.
    expect(desktopApp('lonely.desktop', 'f', entry(['Name=Lonely', 'Exec=lonely-sudo']), '/usr/bin', exists))
      .toMatchObject({ executable: '/usr/bin/lonely-sudo' })
  })

  it('never starts a program that asks for administrator rights to read its help', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hdc-elevate-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const plain = join(root, 'tool')
    const wrapper = join(root, 'tool-launcher')
    await writeFile(plain, '#!/bin/sh\necho "use sudo to install it" >&2\nexec /usr/bin/tool "$@"\n')
    await writeFile(wrapper, '#!/bin/sh\nif [ "$(id -u)" != 0 ]; then\n  pkexec /usr/bin/tool "$@"\nfi\n')
    expect(elevatesPrivileges(plain)).toBe(false)
    expect(elevatesPrivileges(wrapper)).toBe(true)
    expect(elevatesPrivileges('/usr/bin/pkexec')).toBe(true)
    expect(elevatesPrivileges(join(root, 'ettercap-pkexec'))).toBe(true)

    const started: string[] = []
    const run: ProbeRunner = (argv) => {
      started.push(argv[0] ?? '')
      return Promise.resolve({ stdout: '', stderr: '', code: 1, timedOut: false })
    }
    const app: InstalledApp = { key: 'tool.desktop', name: 'Tool', kind: 'desktop', executable: wrapper, launch: [wrapper], source: 'test' }
    const profile = await probeApp(app, { id: 'tool', platform: 'linux', environment: {}, run })
    expect(started).not.toContain(wrapper)
    expect(profile.notes.join(' ')).toContain('asks for administrator rights')
  })

  it('keeps env in launch, preserves multi-app Flatpak args, filters OnlyShowIn/NotShowIn, and skips URL bookmarks', () => {
    const existing = new Set([
      '/usr/bin/env', '/usr/bin/gnome-calculator', '/usr/bin/flatpak', '/usr/bin/x-www-browser', '/usr/bin/xdg-open',
    ])
    const exists = (file: string) => existing.has(file)
    const entry = (lines: string[]) => ['[Desktop Entry]', 'Type=Application', ...lines].join('\n')

    expect(desktopApp('calc.desktop', 'f', entry([
      'Name=Calculator', 'Exec=env -u WAYLAND_DISPLAY GDK_BACKEND=x11 gnome-calculator --mode=basic',
    ]), '/usr/bin', exists)).toMatchObject({
      executable: '/usr/bin/gnome-calculator',
      launch: ['/usr/bin/env', '-u', 'WAYLAND_DISPLAY', 'GDK_BACKEND=x11', '/usr/bin/gnome-calculator', '--mode=basic'],
    })

    const writer = desktopApp('org.libreoffice.Writer.desktop', 'f', entry([
      'Name=LibreOffice Writer',
      'X-Flatpak=org.libreoffice.LibreOffice',
      'Exec=/usr/bin/flatpak run --branch=stable --arch=x86_64 --command=libreoffice'
        + ' --file-forwarding org.libreoffice.LibreOffice --writer @@ %U @@',
    ]), '/usr/bin', exists)
    const calc = desktopApp('org.libreoffice.Calc.desktop', 'f', entry([
      'Name=LibreOffice Calc',
      'X-Flatpak=org.libreoffice.LibreOffice',
      'Exec=/usr/bin/flatpak run --command libreoffice org.libreoffice.LibreOffice --calc @@u %U @@',
    ]), '/usr/bin', exists)
    expect(writer?.launch).toEqual(['flatpak', 'run', '--command=libreoffice', 'org.libreoffice.LibreOffice', '--writer'])
    expect(calc?.launch).toEqual(['flatpak', 'run', '--command=libreoffice', 'org.libreoffice.LibreOffice', '--calc'])
    expect(writer?.launch.join('\0')).not.toBe(calc?.launch.join('\0'))

    // OnlyShowIn / NotShowIn against XDG_CURRENT_DESKTOP.
    expect(desktopApp('kde.desktop', 'f', entry([
      'Name=System Monitor', 'Exec=gnome-calculator', 'OnlyShowIn=KDE;',
    ]), '/usr/bin', exists, 'ubuntu:GNOME')).toBeUndefined()
    expect(desktopApp('gnome.desktop', 'f', entry([
      'Name=System Monitor', 'Exec=gnome-calculator', 'OnlyShowIn=GNOME;',
    ]), '/usr/bin', exists, 'ubuntu:GNOME')).toBeDefined()
    expect(desktopApp('no-gnome.desktop', 'f', entry([
      'Name=Hidden on GNOME', 'Exec=gnome-calculator', 'NotShowIn=GNOME;',
    ]), '/usr/bin', exists, 'GNOME')).toBeUndefined()

    // URL bookmark entries are skipped.
    expect(desktopApp('kali-docs.desktop', 'f', entry([
      'Name=Kali Docs', 'Exec=x-www-browser https://www.kali.org/docs/',
    ]), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('link.desktop', 'f', entry([
      'Name=Website', 'Exec=xdg-open http://example.com',
    ]), '/usr/bin', exists)).toBeUndefined()
  })

  it('deduplicates case-colliding desktop ids and guards against directory symlink cycles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-desktop-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const appDir1 = join(dir, 'apps1')
    const appDir2 = join(dir, 'apps2')
    await mkdir(appDir1, { recursive: true })
    await mkdir(appDir2, { recursive: true })
    // Use `package.json` under `.` so POSIX `onPath` resolves cleanly on both Windows and Linux.
    await writeFile(join(appDir1, 'Demo.desktop'), '[Desktop Entry]\nType=Application\nName=Demo One\nExec=package.json\n')
    await writeFile(join(appDir2, 'demo.desktop'), '[Desktop Entry]\nType=Application\nName=Demo Two\nExec=package.json --two\n')
    // Create a symlink cycle when supported (POSIX; Windows may return EPERM without developer mode).
    try {
      await symlink(appDir1, join(appDir1, 'loop'), 'dir')
    } catch (error) {
      // Symlinks require privileges on some Windows setups; the rest of the test still validates case-insensitive dedup.
      void error
    }
    const apps = linuxApps([appDir1, appDir2], '.')
    expect(apps.map(app => app.name)).toEqual(['Demo One'])
  })
})

describe('probe, help parser, companions, and quoting fixes', () => {
  it('safely quotes Windows cmd arguments, rejects CR/LF/NUL, and round-trips through cmd.exe', async () => {
    expect(quoteForCmd('--foo=bar')).toBe('"--foo=bar"')
    expect(quoteForCmd('%PATH%')).toBe('""^%"PATH"^%""')
    expect(quoteForCmd('plain-arg_1.2')).toBe('plain-arg_1.2')
    expect(() => quoteForCmd('a\nb')).toThrow(/CR, LF, or NUL/u)
    expect(() => quoteForCmd('a\rb')).toThrow(/CR, LF, or NUL/u)
    expect(() => quoteForCmd('a\0b')).toThrow(/CR, LF, or NUL/u)

    if (process.platform === 'win32') {
      const dir = await mkdtemp(join(tmpdir(), 'hdc-cmd-'))
      onTestFinished(() => rm(dir, { recursive: true, force: true }))
      const bat = join(dir, 'echo args.cmd')
      await writeFile(
        bat,
        `@echo off\r\n${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n`,
      )
      const args = ['--foo=bar', 'hello world', '%PATH%', 'a&echo PWNED', 'a"&echo PWNED&"b', 'C:\\Program Files\\Foo\\']
      const ran = await runProbe([bat, ...args], { timeoutMs: 10_000 })
      expect(ran.code).toBe(0)
      expect(JSON.parse(ran.stdout.trim())).toEqual(args)
      const rejected = await runProbe([bat, 'bad\necho PWNED'], { timeoutMs: 10_000 })
      expect(rejected.code).toBeNull()
      expect(rejected.stderr).toContain('CR, LF, or NUL')
    }
  })

  it('rejects error-only --help banners (like 7z) and parses gnome-calculator, nmap, blender, chromium, and 7z help', () => {
    expect(looksLikeHelp('7-Zip 26.06 (x64)\n\nCommand Line Error:\nUnsupported command:\n--help\n')).toBe(false)
    expect(looksLikeHelp('Error: unknown option --help\nRun app help for usage.\nSee commands.\n')).toBe(false)

    // Gates /switch to Windows and never matches POSIX paths.
    const posixPaths = 'Options:\n  /etc/app.conf    Config file\n  /x               Switch\n  -v               Verbose\n'
    expect(parseHelp(posixPaths, 'linux').options.map(o => o.flags)).toEqual(['-v'])
    expect(parseHelp(posixPaths, 'win32').options.map(o => o.flags)).toEqual(['/x', '-v'])

    // GNOME Calculator lowercase option values.
    const calc = parseHelp([
      'Application Options:',
      '  -m, --mode=mode                 Start in the given mode',
      '  -s, --solve=equation            Solve the given equation',
      '  -o file                         Write result to file',
    ].join('\n'), 'linux')
    expect(calc.options.map(o => o.flags)).toEqual(['-m, --mode=mode', '-s, --solve=equation', '-o file'])

    // Nmap colon-space options.
    const nmap = parseHelp([
      'TARGET SPECIFICATION:',
      '  -iL <inputfilename>: Input from list of hosts/networks',
      '  -sS/sT/sA/sW/sM: TCP SYN/Connect()/ACK/Window/Maimon scans',
      '  -oN/-oX/-oS/-oG <file>: Output scan in normal formats',
    ].join('\n'), 'linux')
    expect(nmap.options.map(o => o.flags)).toEqual(['-iL <inputfilename>', '-sS/sT/sA/sW/sM', '-oN/-oX/-oS/-oG <file>'])

    // Blender next-line indented descriptions and `-b or --background`, plus Chromium 8+ space indent.
    const blender = parseHelp([
      '-b or --background',
      '\tRun in background (often used for UI-less rendering).',
      '-f or --render-frame <frame>',
      '\tRender frame <frame> and save it.',
      '        -g or --debug           Start within gdb',
    ].join('\n'), 'linux')
    expect(blender.options).toEqual([
      { flags: '-b or --background', description: 'Run in background (often used for UI-less rendering).' },
      { flags: '-f or --render-frame <frame>', description: 'Render frame <frame> and save it.' },
      { flags: '-g or --debug', description: 'Start within gdb' },
    ])

    // 7-Zip <Commands> and <Switches>.
    const sevenZip = parseHelp([
      'Usage: 7z <command> [<switches>...] <archive_name>',
      '',
      '<Commands>',
      '  a : Add files to archive',
      '  x : eXtract files with full paths',
      '',
      '<Switches>',
      '  -ai[r[-|0]]{@listfile|!wildcard} : Include archives',
      '  -bd : disable progress indicator',
      '  -m{Parameters} : set compression Method',
    ].join('\n'), 'win32')
    expect(sevenZip.commands).toEqual([
      { name: 'a', description: 'Add files to archive' },
      { name: 'x', description: 'eXtract files with full paths' },
    ])
    expect(sevenZip.options.map(o => o.flags)).toEqual(['-ai[r[-|0]]{@listfile|!wildcard}', '-bd', '-m{Parameters}'])

    // Inline subcommand args and tightened COMMAND_HEADING.
    const cli = parseHelp([
      'Run a command in a new container.',
      '  notacmd    should not be scraped before Commands heading',
      '',
      'Commands:',
      '  add <file>    Add a file',
      '  init [dir]    Initialize project',
    ].join('\n'), 'linux')
    expect(cli.commands).toEqual([
      { name: 'add', description: 'Add a file' },
      { name: 'init', description: 'Initialize project' },
    ])
  })

  // Windows paths split on backslashes only where Windows path functions apply.
  it.runIf(process.platform === 'win32')('fixes companion discovery for Windows shared dirs, case, normalization, 7z/Blender and old_* skips', () => {
    expect(companionCandidates('C:\\Windows\\System32\\notepad.exe', () => ['foo-cli.exe', 'bar-cmd.exe'])).toEqual([])
    expect(companionCandidates('C:\\Program Files\\app.exe', () => ['other-cli.exe'])).toEqual([])
    expect(companionCandidates('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', () => ['a-cli.exe'])).toEqual([])

    // Case-insensitive self-exclusion on Windows paths (same dir and ../bin).
    const gitBin = join('C:/Git/bin')
    expect(companionCandidates(join(gitBin, 'GIT.EXE'), dir => dir === gitBin ? ['git.exe'] : [])).toEqual([])

    // Antigravity IDE space -> hyphen match, old_* skipped.
    const agListing: Record<string, string[]> = {
      [join('C:/Apps/Antigravity IDE')]: ['Antigravity IDE.exe'],
      [join('C:/Apps/Antigravity IDE', 'bin')]: ['antigravity-ide.cmd', 'old_antigravity-ide.cmd'],
    }
    expect(companionCandidates(join('C:/Apps/Antigravity IDE', 'Antigravity IDE.exe'), dir => agListing[dir] ?? []))
      .toEqual([resolve(join('C:/Apps/Antigravity IDE', 'bin', 'antigravity-ide.cmd'))])

    // 7zFM -> 7z.exe and blender-launcher -> blender.exe.
    const sevenZipDir = join('C:/7-Zip')
    const sevenZipList = (dir: string) => dir === sevenZipDir ? ['7zFM.exe', '7z.exe', '7zG.exe', 'Uninstall.exe'] : []
    expect(companionCandidates(join(sevenZipDir, '7zFM.exe'), sevenZipList))
      .toEqual([resolve(join(sevenZipDir, '7z.exe'))])
    const blenderDir = join('C:/Blender')
    const blenderList = (dir: string) => dir === blenderDir ? ['blender-launcher.exe', 'blender.exe'] : []
    expect(companionCandidates(join(blenderDir, 'blender-launcher.exe'), blenderList))
      .toEqual([resolve(join(blenderDir, 'blender.exe'))])
  })

  it('does not let subdirectories of a bin folder use up companion slots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hdc-comp-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const binDir = join(root, 'bin')
    await mkdir(binDir, { recursive: true })
    for (let i = 0; i < 10; i++) await mkdir(join(binDir, `demo-dir-${String(i)}`))
    const cliFile = join(binDir, 'demo.cmd')
    await writeFile(cliFile, '@echo off\r\n')
    expect(companionCandidates(join(root, 'demo.exe'))).toEqual([resolve(cliFile)])
  })

  it('scrubs secrets and ELECTRON_RUN_AS_NODE, suppresses D-Bus/QT offscreen, moves x-scheme-handler, checks AT-SPI', async () => {
    const envs: (Record<string, string | undefined> | undefined)[] = []
    const run: ProbeRunner = (argv, options) => {
      if (argv[0] === '/usr/bin/mytool') {
        envs.push(options.env)
        if (argv[1] === '--help') {
          return Promise.resolve({ stdout: 'MyTool 2.4.0\nUsage: mytool [opts]\n  -v  verbose\n', stderr: '', code: 0, timedOut: false })
        }
        // --version errors, so probe must fall back to versionLine(help).
        return Promise.resolve({ stdout: '', stderr: 'unknown option --version', code: 1, timedOut: false })
      }
      if (argv[0] === 'dpkg-query' && argv[1] === '-S') {
        return Promise.resolve({ stdout: 'mytool: /usr/bin/mytool\n', stderr: '', code: 0, timedOut: false })
      }
      if (argv[0] === 'dpkg-query' && argv[1] === '-W') {
        return Promise.resolve({ stdout: '2.4.0-1\n', stderr: '', code: 0, timedOut: false })
      }
      if (argv[0] === 'python3') return Promise.resolve({ stdout: '0\n', stderr: '', code: 0, timedOut: false })
      return Promise.resolve({ stdout: '', stderr: '', code: 1, timedOut: false })
    }
    const app: InstalledApp = {
      key: 'mytool.desktop',
      name: 'MyTool',
      kind: 'desktop',
      executable: '/usr/bin/mytool',
      launch: ['/usr/bin/mytool'],
      mimeTypes: ['text/html', 'x-scheme-handler/http', 'x-scheme-handler/https'],
      source: 'test',
    }
    const profile = await probeApp(app, {
      id: 'mytool',
      run,
      platform: 'linux',
      environment: {
        PATH: '/usr/bin',
        DEEPSEEK_API_KEY: 'secret-key',
        MY_TOKEN: 'secret-token',
        DSH_HOME: '/tmp/dsh',
        ELECTRON_RUN_AS_NODE: '1',
        DISPLAY: ':0',
        WAYLAND_DISPLAY: 'wayland-0',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
        XDG_SESSION_TYPE: 'wayland',
      },
      home: tmpdir(),
    })

    // Original app object is NOT mutated.
    expect(app.version).toBeUndefined()
    expect(profile.app.version).toBe('2.4.0-1')
    // x-scheme-handler/* moved to protocols.
    expect(profile.fileTypes).toEqual(['text/html'])
    expect(profile.protocols).toEqual(['http', 'https'])
    // Version fell back to help header.
    expect(profile.clis[0]?.version).toBe('MyTool 2.4.0')
    // Environment scrubbed and headless.
    const helpEnv = envs[0]
    expect(helpEnv?.['PATH']).toBe('/usr/bin')
    expect(helpEnv?.['DEEPSEEK_API_KEY']).toBeUndefined()
    expect(helpEnv?.['MY_TOKEN']).toBeUndefined()
    expect(helpEnv?.['DSH_HOME']).toBeUndefined()
    expect(helpEnv?.['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(helpEnv?.['DISPLAY']).toBeUndefined()
    expect(helpEnv?.['WAYLAND_DISPLAY']).toBeUndefined()
    expect(helpEnv?.['DBUS_SESSION_BUS_ADDRESS']).toBeUndefined()
    expect(helpEnv?.['XDG_SESSION_TYPE']).toBeUndefined()
    expect(helpEnv?.['QT_QPA_PLATFORM']).toBeUndefined()
    // AT-SPI child count 0 marks accessibility not ready.
    expect(profile.accessibility.ready).toBe(false)
    expect(profile.accessibility.note).toContain('no desktop apps')
  })

  it('skips sibling .bat when console .exe answered, handles registration errors, and parses quoted/Flatpak D-Bus Exec', async () => {
    // D-Bus Exec unquoting and Flatpak support.
    expect(dbusNamesFor([
      '[D-BUS Service]\nName=org.example.Quoted\nExec="/usr/bin/my-app" --gapplication-service',
      '[D-BUS Service]\nName=org.example.Flat\nExec=/usr/bin/flatpak run --branch=stable org.example.Flat',
      '[D-BUS Service]\nName=org.example.ArgOnly\nExec=/usr/bin/other --target my-app',
    ], 'my-app')).toEqual(['org.example.Quoted'])
    expect(dbusNamesFor([
      '[D-BUS Service]\nName=org.example.Flat\nExec=/usr/bin/flatpak run --branch=stable org.example.Flat',
    ], 'org.example.Flat')).toEqual(['org.example.Flat'])

    // WINDOWS_REGISTRATIONS inspects direct URL protocols, WOW6432Node COM, and skips non-automation OLE Insertable classes.
    expect(WINDOWS_REGISTRATIONS).toContain('DirectProtocols')
    expect(WINDOWS_REGISTRATIONS).toContain('WOW6432Node')
    expect(WINDOWS_REGISTRATIONS).toContain('Insertable')

    // Windows probe: skips pycharm.bat when pycharm.exe answers, and avoids contradictory GUI notes on unreadable exe.
    const dir = await mkdtemp(join(tmpdir(), 'hdc-pycharm-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const binDir = join(dir, 'bin')
    await mkdir(binDir, { recursive: true })
    const pe = (subsystem: number) => {
      const bytes = new Uint8Array(512)
      bytes.set([0x4d, 0x5a])
      new DataView(bytes.buffer).setUint32(0x3c, 0x80, true)
      bytes.set([0x50, 0x45, 0, 0], 0x80)
      new DataView(bytes.buffer).setUint16(0x80 + 24 + 68, subsystem, true)
      return bytes
    }
    const guiExe = join(binDir, 'pycharm64.exe')
    const cliExe = join(binDir, 'pycharm.exe')
    const batFile = join(binDir, 'pycharm.bat')
    await writeFile(guiExe, pe(2))
    await writeFile(cliExe, pe(3))
    await writeFile(batFile, '@echo off\r\n')

    const asked: string[] = []
    const run: ProbeRunner = (argv) => {
      if (argv[0] === 'powershell.exe') {
        return Promise.resolve({ stdout: '', stderr: 'timed out', code: null, timedOut: true })
      }
      asked.push(argv[0] ?? '')
      if (argv[0] === cliExe && argv[1] === '--help') {
        return Promise.resolve({
          stdout: 'PyCharm 2026.3\nUsage: pycharm [options]\n  --version   Show version\n',
          stderr: '',
          code: 0,
          timedOut: false,
        })
      }
      if (argv[0] === cliExe && argv[1] === '--version') {
        return Promise.resolve({ stdout: 'PyCharm 2026.3\n', stderr: '', code: 0, timedOut: false })
      }
      return Promise.resolve({ stdout: '', stderr: '', code: 1, timedOut: false })
    }
    const profile = await probeApp({
      key: guiExe.toLowerCase(), name: 'PyCharm', kind: 'desktop', executable: guiExe, launch: [guiExe], source: 'test',
    }, { id: 'pycharm', run, platform: 'win32', environment: {}, home: tmpdir() })

    expect(profile.clis.map(cli => cli.label)).toEqual(['pycharm.exe'])
    expect(asked.includes(batFile)).toBe(false)
    expect(profile.notes.join(' ')).toContain('Windows registrations could not be read: timed out.')

    // Unreadable executable emits "could not be read" without contradictory "is a window program".
    const missing = await probeApp({
      key: 'store!app', name: 'StoreApp', kind: 'store', executable: join(dir, 'nope.exe'), launch: ['explorer.exe'], source: 'store',
    }, {
      id: 'store',
      run: () => Promise.resolve({ stdout: '{}', stderr: '', code: 0, timedOut: false }),
      platform: 'win32',
      environment: {},
      home: tmpdir(),
    })
    expect(missing.notes.join(' ')).toContain('could not be read')
    expect(missing.notes.join(' ')).not.toContain('is a window program')

    // Darwin platform skips Linux dpkg-query/man/atspi probes.
    const darwinCalls: string[] = []
    const darwin = await probeApp({
      key: 'mac-app', name: 'MacApp', kind: 'desktop', executable: '/Applications/App', launch: ['/Applications/App'], source: 'test',
    }, {
      id: 'mac-app',
      run: (argv) => { darwinCalls.push(argv[0] ?? ''); return Promise.resolve({ stdout: '', stderr: '', code: 1, timedOut: false }) },
      platform: 'darwin',
      environment: {},
      home: tmpdir(),
    })
    expect(darwin.accessibility).toMatchObject({ api: 'none', ready: false })
    expect(darwinCalls).not.toContain('dpkg-query')
    expect(darwinCalls).not.toContain('python3')
  })

  it('ranks exact executable-stem CLIs above prefix-matched companions (code.cmd ahead of code-tunnel.exe)', () => {
    const makeCli = (label: string, commands: number, options: number): AppCli => ({
      command: [label],
      label,
      helpFlag: '--help',
      help: '',
      commands: Array.from({ length: commands }, (_, i) => ({ name: `c${String(i)}`, description: '' })),
      options: Array.from({ length: options }, (_, i) => ({ flags: `--o${String(i)}`, description: '' })),
    })
    const vscode: InstalledApp = {
      key: 'c:\\vscode\\code.exe',
      name: 'Visual Studio Code',
      kind: 'desktop',
      executable: 'C:\\VSCode\\Code.exe',
      launch: ['C:\\VSCode\\Code.exe'],
      source: 'test',
    }
    const ranked = rankClis([makeCli('code-tunnel.exe', 8, 23), makeCli('code.cmd', 4, 26)], vscode)
    expect(ranked.map(cli => cli.label)).toEqual(['code.cmd', 'code-tunnel.exe'])
  })
})
