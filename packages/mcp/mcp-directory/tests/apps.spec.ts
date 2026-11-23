import { describe, expect, it, onTestFinished } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  APP_SERVER_SOURCE, appClientConfig, appId, appSkillBody, appStatus, companionCandidates, dbusNamesFor, desktopApp, desktopDirs,
  innerCommand, looksLikeHelp, manualSummary, mergeWindowsDiscovery, parseDesktopEntry, parseExec, parseHelp, probeApp, programKind,
  rankClis, splitWindowsArgs, StdioMcp, verifyApp, versionLine, writeAppServer,
} from '../src/index.ts'
import type { AppCli, AppProfile, InstalledApp, ProbeRunner, WindowsDiscovery } from '../src/index.ts'

const nodeApp: InstalledApp = {
  key: 'node-test', name: 'Node Test', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test',
}

/** A profile whose command line is this Node, so the generated server can be driven without any other program. */
function nodeProfile(extra: Partial<AppProfile> = {}): AppProfile {
  return {
    format: 1, id: 'node-test', name: 'Node Test', platform: process.platform, probedAt: '2026-11-23T00:00:00.000Z', app: nodeApp,
    clis: [{ command: [process.execPath], label: 'node', helpFlag: '--help', help: 'Usage: node [options]', commands: [], options: [] }],
    fileTypes: ['.js'], protocols: [], com: [], dbus: [], dataDirs: [],
    accessibility: { api: process.platform === 'win32' ? 'uia' : 'atspi', ready: true, note: 'test' },
    running: [], checks: [], notes: ['a note'], ...extra,
  }
}

describe('App Control discovery', () => {
  it('reads a desktop entry\'s untranslated keys from its main group only', () => {
    expect(parseDesktopEntry([
      '# comment', '[Desktop Entry]', 'Name=Text Editor', 'Name[de]=Texteditor', 'Exec=mousepad %F', 'Type=Application',
      '[Desktop Action new-window]', 'Name=New Window', 'Exec=mousepad --new',
    ].join('\n'))).toEqual({ Name: 'Text Editor', Exec: 'mousepad %F', Type: 'Application' })
  })

  it('splits Exec as the specification does: quotes, escapes, field codes and %%', () => {
    expect(parseExec('mousepad %F')).toEqual(['mousepad'])
    expect(parseExec('"/opt/My App/app" --flag "a \\"b\\"" %u')).toEqual(['/opt/My App/app', '--flag', 'a "b"'])
    expect(parseExec('app --percent=100%% --url=%u')).toEqual(['app', '--percent=100%', '--url='])
    expect(parseExec('  spaced   out  ')).toEqual(['spaced', 'out'])
  })

  it('turns a desktop entry into an app, or skips hidden, broken and missing ones', () => {
    const exists = (path: string) => ['/usr/bin/mousepad', '/usr/bin/gnome-calculator', '/snap/bin/firefox', '/usr/bin/flatpak'].includes(path)
    const entry = (lines: string[]) => ['[Desktop Entry]', 'Type=Application', ...lines].join('\n')
    expect(desktopApp('mousepad.desktop', '/usr/share/applications/mousepad.desktop',
      entry(['Name=Mousepad', 'Exec=mousepad %F', 'Comment=Edit text', 'Categories=Utility;TextEditor;', 'MimeType=text/plain;']), '/usr/bin', exists))
      .toEqual({
        key: 'mousepad.desktop', name: 'Mousepad', kind: 'desktop', executable: '/usr/bin/mousepad', launch: ['/usr/bin/mousepad'],
        description: 'Edit text', categories: ['Utility', 'TextEditor'], mimeTypes: ['text/plain'], packageId: 'mousepad.desktop',
        source: '/usr/share/applications/mousepad.desktop',
      })
    expect(desktopApp('a.desktop', 'f', entry(['Name=A', 'Exec=mousepad', 'NoDisplay=true']), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('a.desktop', 'f', entry(['Name=A', 'Exec=mousepad', 'Hidden=true']), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('a.desktop', 'f', entry(['Name=A', 'Exec=gone']), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('a.desktop', 'f', entry(['Name=A', 'Exec=mousepad', 'TryExec=gone']), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('a.desktop', 'f', entry(['Exec=mousepad']), '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('a.desktop', 'f', '[Desktop Entry]\nType=Link\nName=A\nExec=mousepad', '/usr/bin', exists)).toBeUndefined()
    expect(desktopApp('calc.desktop', 'f', entry(['Name=Calculator', 'Exec=env GDK_BACKEND=x11 gnome-calculator --mode=basic']), '/usr/bin', exists))
      .toMatchObject({ executable: '/usr/bin/gnome-calculator', launch: ['env', 'GDK_BACKEND=x11', '/usr/bin/gnome-calculator', '--mode=basic'], kind: 'desktop' })
    expect(desktopApp('org.gimp.GIMP.desktop', 'f', entry(['Name=GIMP', 'Exec=/usr/bin/flatpak run --branch=stable org.gimp.GIMP @@ %F @@']), '/usr/bin', exists))
      .toMatchObject({ kind: 'flatpak', executable: undefined, launch: ['flatpak', 'run', 'org.gimp.GIMP'], packageId: 'org.gimp.GIMP' })
    expect(desktopApp('firefox.desktop', 'f', entry(['Name=Firefox', 'Exec=/snap/bin/firefox %u']), '/usr/bin', exists))
      .toMatchObject({ kind: 'snap', executable: '/snap/bin/firefox' })
  })

  it('reads the program a terminal or shell wrapper runs', () => {
    expect(innerCommand('exec-in-shell', ['aircrack-ng --help'])).toBe('aircrack-ng')
    expect(innerCommand('x-terminal-emulator', ['-e', 'htop'])).toBe('htop')
    expect(innerCommand('bash', ['-c', 'nmap -h; bash'])).toBe('nmap')
    expect(innerCommand('xterm', ['-hold'])).toBeUndefined()
    expect(innerCommand('xterm', ['-e', '--version'])).toBeUndefined()
    expect(innerCommand('mousepad', ['file'])).toBeUndefined()
    expect(innerCommand('exec-in-shell', ['sudo -E arpspoof -h'])).toBe('arpspoof')
    expect(innerCommand('exec-in-shell', ['sudo'])).toBeUndefined()
    const exists = (path: string) => ['/usr/share/kali-menu/exec-in-shell', '/usr/bin/aircrack-ng'].includes(path)
    const app = desktopApp('kali-aircrack-ng.desktop', 'f', ['[Desktop Entry]', 'Type=Application', 'Name=aircrack-ng',
      'Exec=/usr/share/kali-menu/exec-in-shell "aircrack-ng --help"', 'Terminal=true'].join('\n'), '/usr/bin', exists)
    expect(app).toMatchObject({ executable: '/usr/bin/aircrack-ng', launch: ['/usr/share/kali-menu/exec-in-shell', 'aircrack-ng --help'] })
  })

  it('reads desktop entries from the XDG folders, most specific first', () => {
    expect(desktopDirs({ XDG_DATA_DIRS: '/a:/b' }, '/home/me')).toEqual([
      '/home/me/.local/share/applications', '/home/me/.local/share/flatpak/exports/share/applications',
      '/var/lib/flatpak/exports/share/applications', '/var/lib/snapd/desktop/applications', '/a/applications', '/b/applications',
    ])
    expect(desktopDirs({ XDG_DATA_HOME: '/data' }, '/home/me')[0]).toBe('/data/applications')
  })

  it('merges the Start menu, the uninstall registry and Store apps without installers, runtimes or duplicates', () => {
    const found: WindowsDiscovery = {
      shortcuts: [
        { name: 'Git Bash', target: 'C:\\Git\\git-bash.exe', args: '--cd-to-home', lnk: 'git.lnk', exists: true },
        { name: 'Uninstall Git', target: 'C:\\Git\\unins000.exe', args: '', lnk: 'u.lnk', exists: true },
        { name: 'Excel', target: 'C:\\Office\\EXCEL.EXE', args: '', lnk: 'x.lnk', exists: true },
        { name: 'Excel copy', target: 'C:\\Office\\EXCEL.EXE', args: '', lnk: 'x2.lnk', exists: true },
        { name: 'Work Editor', target: 'C:\\Tools\\editor.exe', args: '--profile "Work Dir"', lnk: 'e.lnk', exists: true },
        { name: 'Error log', target: 'C:\\Windows\\notepad.exe', args: '"C:\\db\\err.log"', lnk: 'log.lnk', exists: true },
        { name: 'Gone', target: 'C:\\gone.exe', args: '', lnk: 'g.lnk', exists: false },
        { name: 'Web page', target: 'https://example.com', args: '', lnk: 'w.lnk', exists: true },
      ],
      uninstall: [
        { name: 'Git', version: '2.56.1', publisher: 'Git Community', location: 'C:\\Git\\', icon: 'C:\\Git\\git-bash.exe,0' },
        { name: 'Microsoft Office', version: '16.0', publisher: 'Microsoft Corporation', location: 'C:\\Office', icon: '' },
        { name: 'Tool', version: '1.0', publisher: 'Me', location: '', icon: '"C:\\Tool\\tool.exe"' },
        { name: 'Visual C++ Redistributable', version: '14', publisher: 'Microsoft', location: '', icon: 'C:\\x\\run.exe' },
        { name: 'Cached', version: '1', publisher: 'X', location: '', icon: 'C:\\ProgramData\\Package Cache\\{1}\\thing.exe' },
        { name: 'Excel', version: '16', publisher: 'Microsoft', location: '', icon: 'C:\\Office\\other.exe' },
      ],
      store: [
        { name: 'Calculator', appId: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', version: '11.2607', publisher: 'CN=Microsoft Corporation, O=Microsoft Corporation', location: 'C:\\WindowsApps\\Calc', executable: 'C:\\WindowsApps\\Calc\\CalculatorApp.exe' },
        { name: 'Help', appId: 'Help!App', version: '', publisher: '', location: '', executable: '' },
      ],
    }
    const apps = mergeWindowsDiscovery(found, path => path === 'C:\\Tool\\tool.exe')
    expect(apps.map(app => app.name)).toEqual(['Calculator', 'Excel', 'Git Bash', 'Tool', 'Work Editor'])
    expect(apps.find(app => app.name === 'Git Bash')).toMatchObject({ version: '2.56.1', publisher: 'Git Community', launch: ['C:\\Git\\git-bash.exe', '--cd-to-home'] })
    expect(apps.find(app => app.name === 'Excel')).toMatchObject({ version: '16.0', publisher: 'Microsoft Corporation', location: 'C:\\Office' })
    expect(apps.find(app => app.name === 'Work Editor')?.key).toBe('c:\\tools\\editor.exe --profile "work dir"')
    expect(apps.find(app => app.name === 'Calculator')).toMatchObject({
      kind: 'store', publisher: 'Microsoft Corporation', packageId: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
      launch: ['explorer.exe', 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
    })
    expect(apps.find(app => app.name === 'Tool')).toMatchObject({ source: 'registry', executable: 'C:\\Tool\\tool.exe' })
  })

  it('splits shortcut arguments the way Windows hands them over', () => {
    expect(splitWindowsArgs('--a "b c" ""  d')).toEqual(['--a', 'b c', '', 'd'])
    expect(splitWindowsArgs('')).toEqual([])
  })

  it('names a connected app after the app', () => {
    expect(appId('Visual Studio Code')).toBe('visual-studio-code')
    expect(appId('7-Zip File Manager')).toBe('app-7-zip-file-manager')
    expect(appId('Café Résumé')).toBe('cafe-resume')
    expect(appId('An app with a very long name that goes on and on')).toBe('an-app-with-a-very-long-name-tha')
    expect(appId('!!!')).toBeUndefined()
  })
})

describe('App Control probe', () => {
  it('tells window programs from console programs, Linux programs and scripts', () => {
    const pe = (subsystem: number) => {
      const bytes = new Uint8Array(512)
      bytes.set([0x4d, 0x5a])
      new DataView(bytes.buffer).setUint32(0x3c, 0x80, true)
      bytes.set([0x50, 0x45, 0, 0], 0x80)
      new DataView(bytes.buffer).setUint16(0x80 + 24 + 68, subsystem, true)
      return bytes
    }
    expect(programKind(pe(2))).toEqual({ format: 'pe', subsystem: 'gui' })
    expect(programKind(pe(3))).toEqual({ format: 'pe', subsystem: 'console' })
    expect(programKind(pe(9))).toEqual({ format: 'pe', subsystem: undefined })
    expect(programKind(new Uint8Array([0x4d, 0x5a, ...new Array<number>(80).fill(0)]))).toEqual({ format: 'pe' })
    expect(programKind(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))).toEqual({ format: 'elf' })
    expect(programKind(new TextEncoder().encode('#!/bin/sh\n'))).toEqual({ format: 'script' })
    expect(programKind(new Uint8Array([1, 2]))).toEqual({ format: 'other' })
  })

  it('reads subcommands and options from the usual help layouts', () => {
    const gnu = parseHelp([
      'Usage: tool [OPTION]... FILE', '', 'Options:',
      '  -o, --output <file>   write here', '  -v, --verbose         say more', '      --level=LEVEL     how much', '  /x                    windows switch',
    ].join('\n'))
    expect(gnu.options.map(option => option.flags)).toEqual(['-o, --output <file>', '-v, --verbose', '--level=LEVEL', '/x'])
    expect(gnu.options[0]?.description).toBe('write here')
    const git = parseHelp([
      'usage: git [-v | --version] <command> [<args>]', '', 'These are common Git commands used in various situations:', '',
      'start a working area (see also: git help tutorial)', '   clone      Clone a repository', '   init       Create an empty Git repository', '',
      'grow, mark and tweak your common history', '   commit     Record changes', '   commit     duplicate is skipped',
    ].join('\n'))
    expect(git.commands).toEqual([
      { name: 'clone', description: 'Clone a repository' }, { name: 'init', description: 'Create an empty Git repository' },
      { name: 'commit', description: 'Record changes' },
    ])
    const node = parseHelp(['Commands:', '  build, b    Build it', '  serve', '      Start a server', 'Options:', '  serve2  not a command'].join('\n'))
    expect(node.commands).toEqual([{ name: 'build', description: 'Build it' }, { name: 'serve', description: 'Start a server' }])
  })

  it('knows help from errors, and finds version lines, D-Bus names and manual summaries', () => {
    expect(looksLikeHelp('Usage: a\n  -x  y\nmore')).toBe(true)
    expect(looksLikeHelp('one\n  --a  b\n  --c  d')).toBe(true)
    expect(looksLikeHelp('error: no display')).toBe(false)
    expect(looksLikeHelp('a\nb\nc')).toBe(false)
    expect(versionLine('Tool\nversion 1.2.3\n')).toBe('version 1.2.3')
    expect(versionLine('none')).toBeUndefined()
    expect(dbusNamesFor(['[D-BUS Service]\nName=org.gnome.Calculator\nExec=/usr/bin/gnome-calculator --gapplication-service', 'Name=other\nExec=/bin/other'], 'gnome-calculator'))
      .toEqual(['org.gnome.Calculator'])
    expect(manualSummary('N\bNA\bAME\n  tool\nOPTIONS\n  -x')).toBe('NAME\n  tool')
    expect(manualSummary('NAME\n  only')).toBe('NAME\n  only')
  })

  it('puts the app\'s own command line first and lists companions beside a window program', () => {
    const cli = (label: string, commands: number): AppCli => ({
      command: [label], label, helpFlag: '--help', help: '', commands: Array.from({ length: commands }, (_, index) => ({ name: `c${String(index)}`, description: '' })), options: [],
    })
    const app = { ...nodeApp, name: 'Git CMD', executable: 'C:\\Git\\git-cmd.exe' }
    expect(rankClis([cli('bash.exe', 50), cli('git.exe', 24), cli('x.exe', 1), cli('y.exe', 0), cli('z.exe', 0)], app).map(entry => entry.label))
      .toEqual(['git.exe', 'bash.exe', 'x.exe', 'y.exe'])
    const listing: Record<string, string[]> = {
      [join('C:/App')]: ['app.exe', 'app.com', 'tool-cli.exe', 'app-cmd.exe', 'readme.txt'],
      [join('C:/App', 'bin')]: ['app.cmd', 'app-tunnel.exe', 'unrelated.exe', 'data.json'],
    }
    expect(companionCandidates(join('C:/App', 'app.exe'), dir => listing[dir] ?? [])).toEqual([
      join('C:/App', 'app.com'), join('C:/App', 'tool-cli.exe'), join('C:/App', 'app-cmd.exe'), join('C:/App', 'bin', 'app.cmd'),
      join('C:/App', 'bin', 'app-tunnel.exe'),
    ].map(path => resolve(path)))
    // A program in a shared system folder has no companions there.
    expect(companionCandidates('/usr/bin/mousepad', () => ['mousepad-cli'])).toEqual([])
  })

  it('asks a Linux program for help without a display and stops at a program that waits instead of answering', async () => {
    const calls: { argv: readonly string[]; display: string | undefined }[] = []
    const run: ProbeRunner = (argv, options) => {
      calls.push({ argv, display: options.env?.['DISPLAY'] })
      const command = argv.join(' ')
      if (command.endsWith('tool --help')) return Promise.resolve({ stdout: 'Usage: tool\nCommands:\n  go   Go now\n', stderr: '', code: 0, timedOut: false })
      if (command.endsWith('tool --version')) return Promise.resolve({ stdout: 'tool 3.1\n', stderr: '', code: 0, timedOut: false })
      if (argv[0] === 'man') return Promise.resolve({ stdout: 'NAME\n  tool\n', stderr: '', code: 0, timedOut: false })
      if (argv[0] === 'python3') return Promise.resolve({ stdout: '3\n', stderr: '', code: 0, timedOut: false })
      return Promise.resolve({ stdout: '', stderr: '', code: 1, timedOut: argv[0] === '/usr/bin/waits' })
    }
    const home = await mkdtemp(join(tmpdir(), 'hdc-probe-'))
    onTestFinished(() => rm(home, { recursive: true, force: true }))
    const profile = await probeApp({ ...nodeApp, executable: '/usr/bin/tool', name: 'Tool', version: '1' }, {
      id: 'tool', run, platform: 'linux', environment: { DISPLAY: ':0', PATH: '/usr/bin' }, home,
    })
    expect(profile.clis).toHaveLength(1)
    expect(profile.clis[0]).toMatchObject({ label: 'tool', version: 'tool 3.1', commands: [{ name: 'go', description: 'Go now' }] })
    expect(calls.find(call => call.argv.join(' ') === '/usr/bin/tool --help')?.display).toBeUndefined()
    expect(profile.manual).toBe('NAME\n  tool')
    expect(profile.accessibility).toMatchObject({ api: 'atspi', ready: true })
    // A program that waits gets one try, not one per help flag.
    const waiting: string[][] = []
    await probeApp({ ...nodeApp, executable: '/usr/bin/waits', name: 'Waits', version: '1' }, {
      id: 'waits', run: (argv, options) => { waiting.push([...argv]); return run(argv, options) }, platform: 'linux', environment: {}, home,
    })
    expect(waiting.filter(argv => argv[0] === '/usr/bin/waits')).toHaveLength(1)
  })

  it('reads Windows registrations into the profile and notes a window program it did not start', async () => {
    const run: ProbeRunner = argv => Promise.resolve(argv[0] === 'powershell.exe'
      ? { stdout: JSON.stringify({ fileTypes: ['.txt'], protocols: ['x-app'], com: ['App.Application'], running: [{ pid: 7, title: 'App' }], fileVersion: '1.0', company: 'Me', product: 'App', fileDescription: 'An app' }), stderr: '', code: 0, timedOut: false }
      : { stdout: '', stderr: '', code: 1, timedOut: false })
    const profile = await probeApp({ ...nodeApp, executable: 'C:\\missing\\app.exe', name: 'App' }, { id: 'app', run, platform: 'win32', environment: {}, home: tmpdir() })
    expect(profile).toMatchObject({ fileTypes: ['.txt'], protocols: ['x-app'], com: ['App.Application'], running: [{ pid: 7, title: 'App' }], accessibility: { api: 'uia', ready: true } })
    expect(profile.notes.join(' ')).toContain('could not be read')
    const broken = await probeApp({ ...nodeApp, executable: 'C:\\missing\\app.exe', name: 'App' }, {
      id: 'app', run: () => Promise.resolve({ stdout: 'not json', stderr: '', code: 1, timedOut: false }), platform: 'win32', environment: {}, home: tmpdir(),
    })
    expect(broken.notes.join(' ')).toContain('Windows registrations could not be read')
  })
})

describe('the generated App Control server', () => {
  async function serve(profile: AppProfile) {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-app-server-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    await writeAppServer(dir, profile)
    const server = new StdioMcp(process.execPath, [join(dir, 'server.mjs')])
    onTestFinished(() => { server.close() })
    return { dir, server }
  }

  it('is plain JavaScript that a template cannot break', () => {
    expect(APP_SERVER_SOURCE).not.toContain('`')
    expect(APP_SERVER_SOURCE).not.toContain('${')
  })

  it('speaks MCP and runs the app\'s command line, help and playbook', async () => {
    const { dir, server } = await serve(nodeProfile())
    const init = await server.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }, 10_000) as {
      protocolVersion: string
      serverInfo: { name: string }
      instructions: string
    }
    expect(init.protocolVersion).toBe('2025-03-26')
    expect(init.serverInfo.name).toBe('app-node-test')
    expect(init.instructions).toContain('1) the cli tool')
    expect(await server.request('ping', {}, 10_000)).toEqual({})
    const { tools } = await server.request('tools/list', {}, 10_000) as { tools: { name: string }[] }
    expect(tools.map(tool => tool.name)).toEqual(['info', 'cli', 'help', 'launch', 'windows', 'ui_tree', 'ui_act', 'keys', 'type', 'screenshot', 'close', 'learn', 'report_issue'])
    const ran = await server.call('cli', { args: ['-e', 'console.log(6 * 7)'] }, 20_000)
    expect(ran.isError).toBe(false)
    expect(ran.text).toContain('exit code: 0')
    expect(ran.text).toContain('42')
    const failed = await server.call('cli', { args: ['-e', 'process.exit(3)'] }, 20_000)
    expect(failed).toMatchObject({ isError: true })
    expect(failed.text).toContain('exit code: 3')
    const stdin = await server.call('cli', { args: ['-e', 'process.stdin.pipe(process.stdout)'], stdin: 'piped' }, 20_000)
    expect(stdin.text).toContain('piped')
    expect((await server.call('help', {}, 20_000)).text).toContain('--help')
    expect((await server.call('cli', { args: [], cli: 'nothing' }, 20_000))).toMatchObject({ isError: true })
    await server.call('learn', { notes: '## Print\nUse -p.' }, 10_000)
    await server.call('learn', { notes: 'Then exit.' }, 10_000)
    expect(await readFile(join(dir, 'PLAYBOOK.md'), 'utf8')).toBe('## Print\nUse -p.\n\nThen exit.\n')
    const info = await server.call('info', {}, 10_000)
    expect(info.text).toContain('# Node Test')
    expect(info.text).toContain('Use -p.')
    expect(info.text).toContain('a note')
    expect((await server.call('learn', { notes: 'x'.repeat(20_001), replace: true }, 10_000))).toMatchObject({ isError: true })
    expect((await server.call('nothing', {}, 10_000))).toMatchObject({ isError: true, text: 'Unknown tool nothing' })
    await expect(server.request('nothing/here', {}, 10_000)).rejects.toThrow('Method not found')
    // Closing touches only what launch started: nothing here.
    expect((await server.call('close', {}, 60_000)).text).toMatch(/no open window|not started by launch/u)
  }, 120_000)

  it('offers COM on Windows and D-Bus on Linux only when the app has them', async () => {
    const { server } = await serve(nodeProfile({ com: ['App.Application'], dbus: ['org.example.App'] }))
    const { tools } = await server.request('tools/list', {}, 10_000) as { tools: { name: string }[] }
    const names = tools.map(tool => tool.name)
    expect(names.includes('com')).toBe(process.platform === 'win32')
    expect(names.includes('dbus')).toBe(process.platform !== 'win32')
  })

  it('is checked on its first run, and reports a server that does not start', async () => {
    const { dir } = await serve(nodeProfile())
    const verified = await verifyApp(nodeProfile(), { server: join(dir, 'server.mjs'), map: false })
    expect(verified.checks.map(check => [check.name, check.ok])).toEqual([['start', true], ['info', true], ['cli', true]])
    expect(verified.checks[0]?.detail).toContain('offers 13 tools')
    const broken = await verifyApp(nodeProfile(), { server: join(dir, 'missing.mjs'), map: false })
    expect(broken.checks).toEqual([expect.objectContaining({ name: 'start', ok: false })])
  }, 60_000)
})

describe('a connected app', () => {
  it('runs its server through this program, with its tools in an on-demand group', () => {
    const config = appClientConfig('notepad', 'Notepad', join('/home', 'app-control', 'notepad'), '/usr/bin/node')
    expect(config).toMatchObject({
      transport: 'stdio', serverName: 'notepad', command: '/usr/bin/node', args: [join('/home', 'app-control', 'notepad', 'server.mjs')],
      env: { ELECTRON_RUN_AS_NODE: '1' }, toolGroup: { name: 'mcp-notepad' }, failOnStartupError: false,
    })
  })

  it('shows what it offers, and asks to be connected again when its profile is gone', () => {
    const profile = nodeProfile({ com: ['App.Application'], checks: [{ name: 'cli', ok: true, detail: 'v1' }], gui: { window: 'Main', controls: ['[0] Window'] } })
    expect(appStatus('node-test', { enabled: true, key: 'node-test' }, profile, '/apps/node-test', true)).toMatchObject({
      id: 'node-test', title: 'Node Test', note: '', clis: ['node'], commands: 0, automation: ['App.Application'], fileTypes: 1, controls: 1, playbook: true,
      accessibility: { api: process.platform === 'win32' ? 'uia' : 'atspi', ready: true, note: 'test' },
      probeNotes: ['a note'],
    })
    const missing = appStatus('gone', { enabled: true, key: 'k', title: 'Gone' }, undefined, '/apps/gone', false)
    expect(missing).toMatchObject({
      title: 'Gone', note: 'its profile is missing; connect it again', clis: [], controls: 0,
    })
    expect('accessibility' in missing).toBe(false)
    expect('probeNotes' in missing).toBe(false)
  })

  it('tells an agent the order to work in, its failed checks and its playbook', () => {
    const body = appSkillBody('node-test', nodeProfile({
      checks: [{ name: 'launch', ok: false, detail: 'no window' }], gui: { window: 'Main', controls: ['[0] Window'] },
    }), '## Saved\nDo it.')
    expect(body).toContain('`mcp__node-test__cli`')
    expect(body).toContain('- launch: no window')
    expect(body).toContain('was mapped: 1 controls')
    expect(body).toContain('## Saved\nDo it.')
    const noCliBody = appSkillBody('x', nodeProfile({ clis: [], dbus: ['org.x'] }), '')
    expect(noCliBody).toContain('None answered --help')
    expect(noCliBody).not.toContain('`mcp__x__cli`')
    expect(noCliBody).not.toContain('`mcp__x__help`')
    expect(appSkillBody('x', nodeProfile({ dbus: ['org.x'] }), '')).toContain('`mcp__x__dbus`')
    expect(appSkillBody('x', nodeProfile(), '')).toContain('Nothing is recorded')
  })
})

describe('the live machine', () => {
  // A real probe of this Node: it answers --help on every platform.
  it('probes a real program end to end', async () => {
    const profile = await probeApp(nodeApp, { id: 'node-test' })
    expect(profile.clis[0]?.version).toMatch(/v\d+\./u)
    expect(profile.binary?.format).toBe(process.platform === 'win32' ? 'pe' : 'elf')
    expect(existsSync(process.execPath)).toBe(true)
  }, 120_000)
})
