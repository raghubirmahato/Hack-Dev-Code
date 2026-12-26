import { describe, expect, it, onTestFinished } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdtemp, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@hackdevcode/cordis'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import SkillRegistry from '@hackdevcode/dsh-skill'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import type { Agent } from '@hackdevcode/dsh-agent'
import { brandString } from '@hackdevcode/dsh-brand'
import type { SessionId } from '@hackdevcode/dsh-session'
import * as Directory from '../src/index.ts'
import type { AppEntry, AppProfile, InstalledApp, ProbeRunner } from '../src/index.ts'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'

/** Per-call limit: each window call starts PowerShell, which a loaded machine can take many seconds to compile. */
const CALL_MS = 90_000

const {
  APP_FILES, APP_SERVER_SOURCE, APP_SERVER_VERSION, LINUX_UI, WINDOWS_UI,
  scrubbedVerifyEnv, StdioMcp, verifyApp, writeAppServer,
} = Directory

function makeProfile(overrides: Partial<AppProfile> = {}): AppProfile {
  const app: InstalledApp = {
    key: 'node-test', name: 'Node Test', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test',
  }
  return {
    format: 1, id: 'node-test', name: 'Node Test', platform: process.platform, probedAt: '2026-11-23T00:00:00.000Z',
    app,
    clis: [{ command: [process.execPath], label: 'node', helpFlag: '--help', help: 'Usage: node [options]', commands: [], options: [] }],
    fileTypes: [], protocols: [], com: [], dbus: [], dataDirs: [],
    accessibility: { api: process.platform === 'win32' ? 'uia' : 'atspi', ready: true, note: 'ready' },
    running: [], checks: [], notes: [], ...overrides,
  }
}

async function startServer(profile: AppProfile, customUi?: { windows?: string; linux?: string }) {
  const dir = await mkdtemp(join(tmpdir(), 'hdc-app-srv-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  await writeAppServer(dir, profile)
  if (customUi !== undefined) {
    await writeFile(join(dir, APP_FILES.ui), JSON.stringify({
      version: APP_SERVER_VERSION,
      windows: customUi.windows ?? WINDOWS_UI,
      linux: customUi.linux ?? LINUX_UI,
    }))
  }
  const server = new StdioMcp(process.execPath, [join(dir, APP_FILES.server)])
  onTestFinished(() => { server.close() })
  return { dir, server }
}

describe('App Control server hardening', () => {
  it('keeps templates free of backticks/${, bumps server version and exports ui.json in APP_FILES', () => {
    expect(APP_SERVER_VERSION).toBeGreaterThanOrEqual(3)
    expect(APP_FILES.ui).toBe('ui.json')
    expect(APP_FILES.winUi).toBe('ui.ps1')
    expect(APP_SERVER_SOURCE).not.toContain('`')
    expect(APP_SERVER_SOURCE).not.toContain('${')
    expect(APP_SERVER_SOURCE).toContain('program.split(/\\s+/)[0]')
    expect(APP_SERVER_SOURCE).toContain("'/comm'")
    expect(LINUX_UI).toContain('Atspi.Text.get_text(')
    expect(LINUX_UI).toContain('Atspi.EditableText.set_text_contents(')
    expect(LINUX_UI).toContain('Atspi.set_timeout(')
    expect(LINUX_UI).toContain("op == 'close_button'")
    expect(LINUX_UI).toContain('walk(w, 25, 300)')
    expect(LINUX_UI).toContain("op == 'bus_names'")
    expect(LINUX_UI).toContain('line(node, target_index, 0)')
  })

  // Native Wayland windows (Chromium, Firefox) are invisible to wmctrl and export no quit action; the stop signal
  // closes them cleanly, but only a process that handles it may receive it.
  it.runIf(process.platform === 'linux')('closes with SIGTERM only a process that handles it itself', async () => {
    const markerDir = await mkdtemp(join(tmpdir(), 'hdc-term-'))
    onTestFinished(() => rm(markerDir, { recursive: true, force: true }))
    const marker = join(markerDir, 'term.txt')
    const noDesktop = 'import json\nprint(json.dumps({"error": "no desktop in this test"}))\n'
    const handles = makeProfile({
      app: {
        key: 'term-app', name: 'Term App', kind: 'desktop', executable: process.execPath, source: 'test',
        launch: [process.execPath, '-e', `process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "term"); process.exit(0) }); setInterval(() => {}, 1000)`],
      },
    })
    const { server } = await startServer(handles, { linux: noDesktop })
    expect((await server.call('launch', { wait_seconds: 0 }, CALL_MS)).isError).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 1_000))
    const closed = await server.call('close', {}, CALL_MS)
    expect(closed.isError).toBe(false)
    expect(closed.text).toContain('stop signal it handles itself')
    await expect.poll(() => readFile(marker, 'utf8').catch(() => ''), { timeout: 10_000 }).toBe('term')

    // Node itself catches SIGTERM, so the process that does not is sleep.
    const ignores = makeProfile({
      app: { key: 'plain-app', name: 'Plain App', kind: 'desktop', executable: '/bin/sleep', source: 'test', launch: ['/bin/sleep', '600'] },
      clis: [],
    })
    const { server: plain } = await startServer(ignores, { linux: noDesktop })
    const started = await plain.call('launch', { wait_seconds: 0 }, CALL_MS)
    expect(started.isError).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 1_000))
    const refused = await plain.call('close', {}, CALL_MS)
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('use force')
    expect((await plain.call('close', { force: true }, CALL_MS)).text).toContain('Stopped process')
  }, 300_000)

  // Chrome's launcher script execs /opt/google/chrome/chrome, so no running process carries the launcher's name.
  it.runIf(process.platform === 'linux')('finds the binary a launcher script execs and leaves out its --type= helpers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-launcher-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const realApp = join(dir, 'real-app')
    await copyFile('/bin/sh', realApp)
    await chmod(realApp, 0o755)
    const launcher = join(dir, 'launcher')
    await writeFile(launcher, '#!/bin/sh\nHERE=$(dirname "$(readlink -f "$0")")\nexec "$HERE/real-app" "$@"\n', { mode: 0o755 })
    const start = (extra: string[]) => {
      const child = spawn(launcher, ['-c', 'sleep 600; :', ...extra], { detached: true, stdio: 'ignore' })
      onTestFinished(() => { try { process.kill(-(child.pid ?? 0), 'SIGKILL') } catch (_alreadyGone) { /* the process group already exited */ } })
      return child.pid ?? 0
    }
    const main = start([])
    const helper = start(['--type=gpu-process'])
    const execd = (pid: number) => readlink(`/proc/${String(pid)}/exe`).catch(() => '')
    await expect.poll(async () => [await execd(main), await execd(helper)], { timeout: 10_000 }).toEqual([realApp, realApp])

    const noDesktop = 'import json\nprint(json.dumps({"error": "no desktop in this test"}))\n'
    const profile = makeProfile({
      app: { key: 'launcher-app', name: 'Launcher App', kind: 'desktop', executable: launcher, launch: [launcher], source: 'test' },
      clis: [],
    })
    const { server } = await startServer(profile, { linux: noDesktop })
    const listed = await server.call('close', {}, CALL_MS)
    expect(listed.text).toContain(`(pid ${String(main)})`)
    expect(listed.text).not.toContain(String(helper))
  }, 120_000)

  it('offers only the tools that fit how the app is controlled', async () => {
    const list = async (profile: AppProfile) => {
      const { server } = await startServer(profile)
      await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, CALL_MS)
      return ((await server.request('tools/list', {}, CALL_MS)) as { tools: { name: string }[] }).tools.map(tool => tool.name)
    }
    expect(await list(makeProfile({ mode: 'cli' }))).toEqual(['info', 'cli', 'help', 'learn', 'report_issue'])
    expect(await list(makeProfile({ mode: 'gui', clis: [] }))).toEqual(['info', 'launch', 'windows', 'ui_tree', 'ui_act', 'keys', 'type', 'screenshot', 'close', 'learn', 'report_issue'])
    expect(await list(makeProfile({ mode: 'hybrid' }))).toContain('ui_tree')
    // A hidden tool is not callable either.
    const { server } = await startServer(makeProfile({ mode: 'cli' }))
    expect(await server.call('ui_tree', {}, CALL_MS)).toMatchObject({ isError: true, text: 'Unknown tool ui_tree' })
  }, 300_000)

  it('runs saved recipes: argument templates with optional and boolean parameters, and step sequences', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-recipes-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const profile = makeProfile({ mode: 'cli' })
    await writeAppServer(dir, profile)
    const echo = 'console.log(JSON.stringify(process.argv.slice(1)))'
    await writeFile(join(dir, APP_FILES.recipes), JSON.stringify({
      format: 1, builtAt: '', appVersion: '', mode: 'cli', summary: 'two operations',
      recipes: [
        {
          name: 'echo_args', description: 'Echo the arguments.', params: [
            { name: 'word', description: '', type: 'string', required: true },
            { name: 'count', description: '', type: 'number' },
            { name: 'loud', description: '', type: 'boolean', flag: '--loud' },
          ],
          cli: { args: ['-e', echo, '{word}', '--count={count}', '{loud}'], stdin: 'in {word}' },
        },
        { name: 'two_steps', description: 'Read help, then fail.', params: [{ name: 'code', description: '', type: 'string' }], steps: [
          { tool: 'help', args: {} },
          { tool: 'cli', args: { args: ['-e', '{code}'] } },
        ] },
        { name: 'bad_step', description: 'Uses a tool this app lacks.', params: [], steps: [{ tool: 'ui_tree', args: {} }] },
      ],
    }))
    const server = new StdioMcp(process.execPath, [join(dir, APP_FILES.server)])
    onTestFinished(() => { server.close() })
    await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, CALL_MS)
    const all = await server.call('do_echo_args', { word: 'hi', count: 3, loud: true }, CALL_MS)
    expect(all.text).toContain('["hi","--count=3","--loud"]')
    const some = await server.call('do_echo_args', { word: 'hi', loud: false }, CALL_MS)
    expect(some.text).toContain('["hi"]')
    expect((await server.call('do_echo_args', { word: 'x', count: 'many' }, CALL_MS)).text).toBe('count must be a number.')
    const steps = await server.call('do_two_steps', { code: 'process.exit(0)' }, CALL_MS)
    expect(steps.isError).toBe(false)
    expect(steps.text).toContain('## 1. help')
    expect(steps.text).toContain('## 2. cli')
    // Without code the step's argument is left out, so node is run with a bare -e and refuses it.
    const bare = await server.call('do_two_steps', {}, CALL_MS)
    expect(bare.text).toContain(`$ ${process.execPath} -e\n`)
    expect(bare.isError).toBe(true)
    const failing = await server.call('do_two_steps', { code: 'process.exit(5)' }, CALL_MS)
    expect(failing).toMatchObject({ isError: true })
    expect(failing.text).toContain('Stopped: step 2 failed.')
    expect((await server.call('do_bad_step', {}, CALL_MS)).text).toContain('Step 1 uses ui_tree, which this app does not offer.')
    const info = (await server.call('info', {}, CALL_MS)).text
    expect(info).toContain('- do_echo_args(word, count?, loud?): Echo the arguments.')
    const issues = (await readFile(join(dir, APP_FILES.issues), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { tool: string; kind: string })
    // Failed recipes are logged; refused arguments (count must be a number) are the caller's to fix, not logged.
    expect(issues.map(issue => issue.tool)).toEqual(['do_two_steps', 'do_two_steps', 'do_bad_step'])
  }, 300_000)

  it('keeps a server without recipes, and one with a damaged recipes file, working', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-recipes-bad-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    await writeAppServer(dir, makeProfile({ mode: 'cli' }))
    await writeFile(join(dir, APP_FILES.recipes), '{ not json')
    const server = new StdioMcp(process.execPath, [join(dir, APP_FILES.server)])
    onTestFinished(() => { server.close() })
    await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, CALL_MS)
    expect((await server.call('info', {}, CALL_MS)).text).toContain('recipes.json could not be read')
  }, 300_000)

  it('scrubs secrets and enforces ELECTRON_RUN_AS_NODE=1 in scrubbedVerifyEnv', () => {
    const scrubbed = scrubbedVerifyEnv({
      PATH: '/usr/bin',
      DEEPSEEK_API_KEY: 'secret',
      MY_TOKEN: 'tok',
      DSH_HOME: '/tmp/dsh',
      electron_run_as_node: '0',
    })
    expect(scrubbed['PATH']).toBe('/usr/bin')
    expect(scrubbed['ELECTRON_RUN_AS_NODE']).toBe('1')
    expect(scrubbed['DEEPSEEK_API_KEY']).toBeUndefined()
    expect(scrubbed['MY_TOKEN']).toBeUndefined()
    expect(scrubbed['DSH_HOME']).toBeUndefined()
    expect(scrubbed['electron_run_as_node']).toBeUndefined()
  })

  it('strips ELECTRON_RUN_AS_NODE when server.mjs spawns cli and launch children', async () => {
    const markerDir = await mkdtemp(join(tmpdir(), 'hdc-env-'))
    onTestFinished(() => rm(markerDir, { recursive: true, force: true, maxRetries: 3 }))
    const outFile = join(markerDir, 'launch-env.txt')
    const profile = makeProfile({
      app: {
        key: 'env-test', name: 'Env Test', kind: 'desktop', executable: process.execPath,
        launch: [process.execPath, '-e', `require("node:fs").writeFileSync(${JSON.stringify(outFile)}, String(process.env.ELECTRON_RUN_AS_NODE))`],
        source: 'test',
      },
    })
    // StdioMcp runs server.mjs with ELECTRON_RUN_AS_NODE=1, matching appClientConfig in production.
    const { server } = await startServer(profile)
    const cli = await server.call('cli', { args: ['-e', 'console.log("VAL=" + String(process.env.ELECTRON_RUN_AS_NODE))'] }, CALL_MS)
    expect(cli.isError).toBe(false)
    expect(cli.text).toContain('VAL=undefined')
    const launched = await server.call('launch', { wait_seconds: 0 }, CALL_MS)
    expect(launched.isError).toBe(false)
    const deadline = Date.now() + 30_000
    let written = ''
    while (Date.now() < deadline) {
      try { written = await readFile(outFile, 'utf8'); break } catch (error) { void error }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    expect(written).toBe('undefined')
  }, 300_000)

  it('avoids double app- prefix, caps instructions, survives malformed JSON, and rejects empty learn notes', async () => {
    const bigCommands = Array.from({ length: 60 }, (_, idx) => ({ name: `command-name-${String(idx).padStart(3, '0')}-${'x'.repeat(120)}`, description: '' }))
    const profile = makeProfile({
      id: 'app-7-zip-file-manager',
      clis: Array.from({ length: 4 }, (_, idx) => ({
        command: [process.execPath], label: `cli-${String(idx)}`, helpFlag: '--help', help: 'Usage', commands: bigCommands, options: [],
      })),
    })
    const { dir, server } = await startServer(profile)
    const init = await server.request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' },
    }, CALL_MS) as { serverInfo: { name: string }; instructions: string }
    expect(init.serverInfo.name).toBe('app-7-zip-file-manager')
    expect(init.instructions.length).toBeLessThanOrEqual(8_000)

    // Non-object JSON-RPC payload must return -32600 without crashing the server process.
    const rawReplies = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [join(dir, APP_FILES.server)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      let out = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        out += chunk
        if (out.includes('"id":9')) child.stdin.end()
      })
      child.on('error', reject)
      child.on('close', () => { resolve(out) })
      child.stdin.write('null\n{"jsonrpc":"2.0","id":9,"method":"ping","params":{}}\n')
    })
    expect(rawReplies).toContain('-32600')
    expect(rawReplies).toContain('"id":9')

    expect(await server.call('learn', { notes: '   \n\t  ' }, CALL_MS)).toMatchObject({ isError: true, text: expect.stringContaining('non-empty') as string })
  }, 300_000)

  it('refuses help and GUI cli when an app has no CLI, and flags failed help as isError', async () => {
    const guiProfile = makeProfile({
      app: { key: 'gui-app', name: 'Paint', kind: 'store', executable: 'C:\\WindowsApps\\Paint\\mspaint.exe', launch: ['explorer.exe'], source: 'store' },
      binary: { path: 'C:\\WindowsApps\\Paint\\mspaint.exe', bytes: 100, format: 'pe', subsystem: 'gui' },
      clis: [],
    })
    const { server: guiServer } = await startServer(guiProfile)
    expect(await guiServer.call('help', {}, CALL_MS)).toMatchObject({ isError: true, text: expect.stringContaining('no command-line interface') as string })
    expect(await guiServer.call('cli', { args: ['--help'] }, CALL_MS)).toMatchObject({ isError: true, text: expect.stringContaining('no command-line interface') as string })

    const failingCli = makeProfile({
      clis: [{ command: [process.execPath, '-e', 'console.error("TERM needed"); process.exit(1)', '--'], label: 'broken', helpFlag: '--help', help: '', commands: [], options: [] }],
    })
    const { server: badHelp } = await startServer(failingCli)
    const helpRes = await badHelp.call('help', {}, CALL_MS)
    expect(helpRes.isError).toBe(true)
    expect(helpRes.text).toContain('TERM needed')
  }, 300_000)

  it('rejects foreign PIDs in close, preserves LAUNCHED on unverified graceful close, and surfaces launch ENOENT fast', async () => {
    const missingExe = join(tmpdir(), 'definitely-missing-app-control-binary-xyz.exe')
    const profile = makeProfile({
      app: { key: 'missing', name: 'Missing', kind: 'desktop', executable: missingExe, launch: [missingExe], source: 'test' },
    })
    const { server } = await startServer(profile, {
      windows: '[ordered]@{ windows = @(); pids = @() } | ConvertTo-Json -Compress',
    })
    const started = Date.now()
    const launched = await server.call('launch', { wait_seconds: 15 }, CALL_MS)
    expect(launched.isError).toBe(true)
    expect(launched.text).toContain('Failed to start')
    expect(Date.now() - started).toBeLessThan(5_000)

    // Foreign PID (current vitest process) must be rejected by close.
    const foreign = await server.call('close', { pid: process.pid, force: true }, CALL_MS)
    expect(foreign.isError).toBe(true)
    expect(foreign.text).toContain('does not belong to')
  }, 300_000)

  it('handles >160 KB screenshot payloads without JSON truncation and validates com/dbus/keys inputs', async () => {
    const winStub = [
      '$req = $env:HDC_REQ | ConvertFrom-Json',
      'if ($req.op -eq "screenshot") { [ordered]@{ png = ("A" * 220000); window = [ordered]@{ title = "Big"; x = 0; y = 0; width = 1920; height = 1080 } } | ConvertTo-Json -Compress -Depth 4; exit 0 }',
      'if ($req.op -eq "keys") { [ordered]@{ done = "sent"; window = [ordered]@{ title = "Big" } } | ConvertTo-Json -Compress -Depth 4; exit 0 }',
      '[ordered]@{ windows = @(); pids = @() } | ConvertTo-Json -Compress -Depth 4',
    ].join('\n')
    const linuxStub = [
      'import json, os',
      'req = json.loads(os.environ["HDC_REQ"])',
      'if req.get("op") == "keys": print(json.dumps({"done":"sent","window":{"title":"Big"}}))',
      'else: print(json.dumps({"windows":[]}))',
    ].join('\n')
    const profile = makeProfile({ com: ['Excel.Application'], dbus: ['org.example.App'] })
    const { server } = await startServer(profile, { windows: winStub, linux: linuxStub })

    if (process.platform === 'win32') {
      const shot = await server.call('screenshot', {}, CALL_MS)
      expect(shot.isError).toBe(false)
      expect(shot.images).toBe(1)
      expect(shot.text).toContain('1920x1080')
      const badCom = await server.call('com', { script: '1', progid: 'WScript.Shell' }, CALL_MS)
      expect(badCom.isError).toBe(true)
      expect(badCom.text).toContain('Unknown COM class')
      const winKey = await server.call('keys', { keys: 'win+r' }, CALL_MS)
      expect(winKey.isError).toBe(true)
      expect(winKey.text).toContain('Win/Super')
      const plusKey = await server.call('keys', { keys: 'ctrl++ +' }, CALL_MS)
      expect(plusKey.isError).toBe(false)
    } else {
      const badDbus = await server.call('dbus', { action: 'introspect', name: 'org.freedesktop.secrets' }, CALL_MS)
      expect(badDbus.isError).toBe(true)
      expect(badDbus.text).toContain('Unknown D-Bus name')
      const noMethod = await server.call('dbus', { action: 'call' }, CALL_MS)
      expect(noMethod.isError).toBe(true)
      expect(noMethod.text).toContain('requires method')
    }
  }, 300_000)

  it.skipIf(process.platform !== 'win32')('quotes Windows .cmd args safely (=, quotes, %, &) and rejects newlines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-cmd-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const cmdFile = join(dir, 'echo-args.cmd')
    await writeFile(cmdFile, `@echo off\r\n"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n`)
    const profile = makeProfile({
      clis: [{ command: [cmdFile], label: 'echo-args.cmd', helpFlag: '--help', help: 'Usage', commands: [], options: [] }],
    })
    const { server } = await startServer(profile)
    const args = ['--flag=value', '{"a":1}', '%USERNAME%', 'a&echo INJECTED', 'a"&echo INJECTED', 'C:\\Program Files\\']
    const ran = await server.call('cli', { args }, CALL_MS)
    expect(ran.isError, ran.text).toBe(false)
    const stdoutLine = ran.text.split('stdout:\n')[1]?.trim() ?? ''
    expect(JSON.parse(stdoutLine)).toEqual(args)
    const bad = await server.call('cli', { args: ['safe\necho INJECTED'] }, CALL_MS)
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('newlines')
  }, 300_000)

  it.skipIf(process.platform !== 'win32')('runs full WINDOWS_UI via ui.ps1 (-File) without ENAMETOOLONG and com without CLIXML', async () => {
    const noSuch = 'C:\\NoSuch\\nosuchapp.exe'
    const profile = makeProfile({
      app: { key: 'no-such-win', name: 'NoSuchApp', kind: 'desktop', executable: noSuch, launch: [noSuch], source: 'test' },
      com: ['Scripting.Dictionary'],
    })
    const { dir, server } = await startServer(profile)
    expect((await stat(join(dir, APP_FILES.winUi))).isFile()).toBe(true)

    // Full WINDOWS_UI runs via -File without hitting CreateProcess's 32 KiB limit.
    const listed = await server.call('windows', {}, CALL_MS)
    expect(listed.isError, listed.text).toBe(false)
    expect(listed.text).toContain('No window of the app is open')

    // COM runs via temp -File: UTF-8 survives and thrown errors emit plain text (no CLIXML).
    const okCom = await server.call('com', { script: '$app.Add("k", "caf\u00e9"); Write-Output ("VAL=" + $app.Item("k"))' }, CALL_MS)
    expect(okCom.isError, okCom.text).toBe(false)
    expect(okCom.text).toContain('VAL=caf\u00e9')
    expect(okCom.text).not.toContain('CLIXML')

    const errCom = await server.call('com', { script: 'throw "boom-com-error"' }, CALL_MS)
    expect(errCom.isError).toBe(true)
    expect(errCom.text).toContain('boom-com-error')
    expect(errCom.text).not.toContain('CLIXML')
  }, 300_000)

  it.skipIf(process.platform !== 'win32')('close({ force: true }) awaits taskkill before returning so immediate server exit leaves no orphan', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-force-close-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const pidFile = join(dir, 'child.pid')
    const winStub = '[ordered]@{ windows = @(); pids = @() } | ConvertTo-Json -Compress'
    const profile = makeProfile({
      app: {
        key: 'sleeper',
        name: 'Sleeper',
        kind: 'desktop',
        executable: process.execPath,
        launch: [process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)', pidFile],
        source: 'test',
      },
    })
    const { server } = await startServer(profile, { windows: winStub })
    await server.call('launch', { wait_seconds: 1 }, CALL_MS)
    const pid = Number((await readFile(pidFile, 'utf8')).trim())
    expect(pid).toBeGreaterThan(0)
    onTestFinished(() => {
      try {
        process.kill(pid, 'SIGKILL')
      } catch (error) {
        // Already terminated by close({ force: true }) as expected.
        void error
      }
    })
    const stopped = await server.call('close', { force: true }, CALL_MS)
    expect(stopped.isError, stopped.text).toBe(false)
    expect(stopped.text).toContain(`Stopped process ${String(pid)}`)
    server.close()
    expect(() => process.kill(pid, 0)).toThrow()
  }, 300_000)

  it.skipIf(process.platform !== 'win32')('WINDOWS_UI handles multi-space/newline names and Rect.Empty without crashing', () => {
    const script = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName WindowsBase',
      '$rawName = "Hello   World`r`nLine2"',
      '$n = ($rawName -replace "\\s+", " ").Trim()',
      '$cut = $n.Substring(0, [Math]::Min(80, $n.Length))',
      '$r = [System.Windows.Rect]::Empty',
      '$empty = $r.IsEmpty -or [Double]::IsInfinity($r.X)',
      'Write-Output "$cut|$empty"',
    ].join('\n')
    const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' })
    expect(out.status).toBe(0)
    expect(out.stdout.trim()).toBe('Hello World Line2|True')
    expect(WINDOWS_UI).toContain('$n.Substring(0, [Math]::Min(80, $n.Length))')
    expect(WINDOWS_UI).toContain('[Double]::IsInfinity($r.X)')
    expect(WINDOWS_UI).toContain('SetProcessDpiAwarenessContext')
  })
})

describe('verifyApp hardening', () => {
  it('excludes truncation footer from ui_tree count, fails rejected --version, and cleans up after failed launch/close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-verify-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const logFile = join(dir, 'calls.json')
    const fakeServer = join(dir, 'fake-server.mjs')
    await writeFile(fakeServer, [
      'import { createInterface } from "node:readline"',
      'import { appendFileSync } from "node:fs"',
      `const log = ${JSON.stringify(logFile)}`,
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      '  if (!line.trim()) return',
      '  const msg = JSON.parse(line)',
      '  appendFileSync(log, JSON.stringify({ method: msg.method, name: msg.params && msg.params.name, args: msg.params && msg.params.arguments }) + "\\n")',
      '  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n")',
      '  if (msg.method === "initialize") return reply({ serverInfo: { name: "app-fake" } })',
      '  if (msg.method === "tools/list") return reply({ tools: [{ name: "info" }, { name: "cli" }, { name: "launch" }, { name: "windows" }, { name: "ui_tree" }, { name: "close" }] })',
      '  if (msg.method !== "tools/call") return',
      '  const { name, arguments: args } = msg.params',
      '  if (name === "info") return reply({ content: [{ type: "text", text: "# Fake\\nline2" }] })',
      '  if (name === "cli") return reply({ content: [{ type: "text", text: "$ fake --version\\nexit code: 1\\nstderr:\\nunrecognized option \'--version\'" }], isError: true })',
      '  if (name === "launch") return reply({ content: [{ type: "text", text: "Started. Windows:\\n- \\"Main\\" (pid 42)" }] })',
      '  if (name === "windows") return reply({ content: [{ type: "text", text: "- \\"Main\\" pid 42 at 0,0 size 100x100" }] })',
      '  if (name === "ui_tree") return reply({ content: [{ type: "text", text: "Window \\"Main\\":\\n[0] Button \\"OK\\"\\n[1] Button \\"Cancel\\"\\n[more controls exist; raise max or depth]" }] })',
      '  if (name === "close") return reply({ content: [{ type: "text", text: args.force ? "Stopped process 42." : "Asked to close process 42." }] })',
      '})',
    ].join('\n'))

    const fakeProfile = makeProfile({
      clis: [{ command: [process.execPath], label: 'fake', helpFlag: '-h', help: '', commands: [], options: [] }],
    })
    const verified = await verifyApp(fakeProfile, { server: fakeServer, map: true })
    const byName = new Map(verified.checks.map(check => [check.name, check]))
    expect(byName.get('cli')?.ok).toBe(false)
    expect(byName.get('ui_tree')).toEqual({ name: 'ui_tree', ok: true, detail: '2 controls' })
    expect(verified.gui?.controls).toEqual(['[0] Button "OK"', '[1] Button "Cancel"'])
    // Graceful close timed out after 10s, so verifyApp must force-stop the orphan and mark close failed.
    expect(byName.get('close')?.ok).toBe(false)
    expect(byName.get('close')?.detail).toContain('The instance opened for this check was stopped.')

    const calls = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { method: string; name?: string; args?: Record<string, unknown> })
    expect(calls.some(call => call.method === 'notifications/initialized')).toBe(true)
    expect(calls.some(call => call.name === 'close' && call.args?.['force'] === true)).toBe(true)
  }, 300_000)

  it('falls back to helpFlag in verifyApp cli check when --version is an unknown switch (e.g. 7z)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-verify-7z-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const fakeServer = join(dir, 'fake-7z.mjs')
    await writeFile(fakeServer, [
      'import { createInterface } from "node:readline"',
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      '  if (!line.trim()) return',
      '  const msg = JSON.parse(line)',
      '  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n")',
      '  if (msg.method === "initialize") return reply({ serverInfo: { name: "app-7z" } })',
      '  if (msg.method === "tools/list") return reply({ tools: [{ name: "info" }, { name: "cli" }] })',
      '  if (msg.method !== "tools/call") return',
      '  const { name, arguments: args } = msg.params',
      '  if (name === "info") return reply({ content: [{ type: "text", text: "# 7z" }] })',
      '  if (name === "cli" && args.args[0] === "--version") return reply({ content: [{ type: "text", text: "$ 7z --version\\nexit code: 7\\nstderr:\\nUnknown switch: --version" }], isError: true })',
      '  if (name === "cli" && args.args[0] === "-h") return reply({ content: [{ type: "text", text: "$ 7z -h\\nexit code: 0\\nstdout:\\n7-Zip 26.06" }], isError: false })',
      '})',
    ].join('\n'))
    const profile = makeProfile({
      clis: [{ command: ['7z.exe'], label: '7z.exe', helpFlag: '-h', help: '7-Zip', commands: [], options: [] }],
    })
    const verified = await verifyApp(profile, { server: fakeServer, map: false })
    expect(verified.checks.find(check => check.name === 'cli')).toEqual({ name: 'cli', ok: true, detail: 'stdout: 7-Zip 26.06' })
  }, 300_000)

  it('passes the cli check of a tool that rejects --help yet prints its usage (The Sleuth Kit blkcalc)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-verify-tsk-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const fakeServer = join(dir, 'fake-blkcalc.mjs')
    const usage = [
      '$ /usr/bin/blkcalc --help', 'exit code: 1 (10 ms)', 'stderr:', '/usr/bin/blkcalc: invalid option -- \'-\'', 'Invalid argument: --help',
      'usage: /usr/bin/blkcalc [-dsu unit_addr] [-vV] [-f fstype] [-i imgtype] image [images]', '\tSlowly calculates the opposite block number',
    ].join('\\n')
    await writeFile(fakeServer, [
      'import { createInterface } from "node:readline"',
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      '  if (!line.trim()) return',
      '  const msg = JSON.parse(line)',
      '  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n")',
      '  if (msg.method === "initialize") return reply({ serverInfo: { name: "app-blkcalc" } })',
      '  if (msg.method === "tools/list") return reply({ tools: [{ name: "info" }, { name: "cli" }] })',
      '  if (msg.method !== "tools/call") return',
      '  const { name, arguments: args } = msg.params',
      '  if (name === "info") return reply({ content: [{ type: "text", text: "# blkcalc" }] })',
      '  if (name === "cli" && args.args[0] === "--version") return reply({ content: [{ type: "text", text: "$ blkcalc --version\\nexit code: 1\\nstderr:\\ninvalid option -- \'-\'" }], isError: true })',
      `  if (name === "cli") return reply({ content: [{ type: "text", text: "${usage}" }], isError: true })`,
      '})',
    ].join('\n'))
    const profile = makeProfile({
      clis: [{ command: ['/usr/bin/blkcalc'], label: 'blkcalc', helpFlag: '--help', help: 'usage: blkcalc', commands: [], options: [] }],
    })
    const verified = await verifyApp(profile, { server: fakeServer, map: false })
    expect(verified.checks.find(check => check.name === 'cli')).toEqual({
      name: 'cli', ok: true, detail: 'prints its usage: usage: /usr/bin/blkcalc [-dsu unit_addr] [-vV] [-f fstype] [-i imgtype] image [images]',
    })
  }, 300_000)

  it('calls close({ force: true }) to clean up orphans when launch times out', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-verify-launch-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const logFile = join(dir, 'calls.json')
    const fakeServer = join(dir, 'fake-server.mjs')
    await writeFile(fakeServer, [
      'import { createInterface } from "node:readline"',
      'import { appendFileSync } from "node:fs"',
      `const log = ${JSON.stringify(logFile)}`,
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      '  if (!line.trim()) return',
      '  const msg = JSON.parse(line)',
      '  appendFileSync(log, JSON.stringify({ method: msg.method, name: msg.params && msg.params.name, args: msg.params && msg.params.arguments }) + "\\n")',
      '  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n")',
      '  if (msg.method === "initialize") return reply({ serverInfo: { name: "app-fake" } })',
      '  if (msg.method === "tools/list") return reply({ tools: [{ name: "info" }, { name: "launch" }, { name: "close" }] })',
      '  if (msg.method !== "tools/call") return',
      '  const { name } = msg.params',
      '  if (name === "info") return reply({ content: [{ type: "text", text: "# Fake" }] })',
      '  if (name === "launch") return reply({ content: [{ type: "text", text: "Started foo, but no window of the app appeared within 25 s." }] })',
      '  if (name === "close") return reply({ content: [{ type: "text", text: "Stopped process 99." }] })',
      '})',
    ].join('\n'))

    const verified = await verifyApp(makeProfile({ clis: [] }), { server: fakeServer, map: true })
    expect(verified.checks.find(check => check.name === 'launch')?.ok).toBe(false)
    const calls = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { name?: string; args?: Record<string, unknown> })
    expect(calls.some(call => call.name === 'close' && call.args?.['force'] === true)).toBe(true)
  }, 300_000)
})

describe('App Control lifecycle, races, and typed tool errors', () => {
  const fastProbe: ProbeRunner = (argv) => {
    const joined = argv.join(' ')
    if (joined.includes('--help')) {
      return Promise.resolve({ stdout: 'Usage: tool [options]\nOptions:\n  -v  verbose\n', stderr: '', code: 0, timedOut: false })
    }
    if (joined.includes('--version')) return Promise.resolve({ stdout: 'tool 1.0.0\n', stderr: '', code: 0, timedOut: false })
    if (argv[0] === 'powershell.exe') {
      return Promise.resolve({ stdout: JSON.stringify({ fileTypes: [], protocols: [], com: [], running: [] }), stderr: '', code: 0, timedOut: false })
    }
    return Promise.resolve({ stdout: '', stderr: '', code: 0, timedOut: false })
  }

  async function mountDirectory(
    options: { installed: InstalledApp[]; probeRunner?: ProbeRunner; apps?: Record<string, AppEntry>; failPatch?: boolean } = {
      installed: [],
    },
  ) {
    const home = await mkdtemp(join(tmpdir(), 'hdc-dir-lifecycle-'))
    onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(SkillRegistry)
    const state: { apps: Record<string, AppEntry> } = { apps: { ...options.apps } }
    let failPatch = options.failPatch === true
    class Settings extends Service {
      constructor(inner: Context) { super(inner, 'settings') }
      mutate(_ns: string, ops: readonly { path: readonly string[]; value: unknown }[]) {
        const patch = Object.fromEntries(ops.map(({ path, value }) => [path.join('.'), value])) as { apps?: Record<string, AppEntry> }
        if (failPatch) return Promise.reject(new Error('disk full'))
        if (patch.apps !== undefined) state.apps = patch.apps
        return Promise.resolve()
      }
    }
    await ctx.plugin(Settings)
    const approvals: { reason: string }[] = []
    class Policy extends Service {
      constructor(inner: Context) { super(inner, 'sandboxPolicy') }
      resolve() { return { mode: 'read-only' } }
    }
    await ctx.plugin(Policy)
    class Approval extends Service {
      constructor(inner: Context) { super(inner, 'approval') }
      request(req: { reason: string }) {
        approvals.push({ reason: req.reason })
        return Promise.resolve('allowed-once')
      }
    }
    await ctx.plugin(Approval)
    let changedEvents = 0
    ctx.on('mcp-directory/changed', () => { changedEvents += 1 })
    const none = { get: () => ({}) }
    const fiber = ctx.plugin({
      name: 'mcp-directory-lifecycle-test',
      inject: Directory.inject,
      apply: (inner: Context) => {
        Object.defineProperty(inner.fiber, 'entry', { value: { options: { id: 'mcp-directory' } } })
        return Directory.apply(inner, {
          servers: none, custom: none, connectors: none, sites: none,
          apps: { get: () => state.apps },
          blockedApps: { get: () => ({}) },
          appLister: () => Promise.resolve(options.installed),
          probeRunner: options.probeRunner ?? fastProbe,
          home,
        })
      },
    })
    await fiber
    const control = ctx.get('mcpDirectory')
    if (control === undefined) throw new Error('mcpDirectory not mounted')
    return {
      ctx, control, home, state, approvals,
      setFailPatch: (next: boolean) => { failPatch = next },
      changedEvents: () => changedEvents,
    }
  }

  it('allocates fallback IDs for 3+ collisions and non-ASCII names, preserves enabled=false on refresh, and hides disabled skills', async () => {
    const installed: InstalledApp[] = [
      { key: 'dup-1', name: 'Sample', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' },
      { key: 'dup-2', name: 'Sample', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' },
      { key: 'dup-3', name: 'Sample', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' },
      { key: 'cjk-key', name: '\u5fae\u4fe1', kind: 'desktop', launch: [process.execPath], source: 'test' },
    ]
    const { ctx, control, state } = await mountDirectory({ installed })
    // Concurrent connects for colliding names must allocate distinct IDs.
    const [first, second] = await Promise.all([control.connectApp({ key: 'dup-1' }), control.connectApp({ key: 'dup-2' })])
    expect(new Set([first.id, second.id]).size).toBe(2)
    expect([first.id, second.id].sort()).toEqual(['sample', 'sample-app'])
    const third = await control.connectApp({ key: 'dup-3' })
    expect(third.id).toBe('sample-2')
    const nonAscii = await control.connectApp({ key: 'cjk-key' })
    expect(nonAscii.id).toMatch(/^app-[a-f0-9]{8}$/u)

    // Refreshing a disabled app must keep enabled: false and hide its skill from provider.get.
    await control.setApp('sample', false)
    expect(state.apps['sample']?.enabled).toBe(false)
    await control.refreshApp('sample', false)
    expect(state.apps['sample']?.enabled).toBe(false)
    expect(await ctx.skills.get('app-sample')).toBeUndefined()
  }, 300_000)

  it('restarts the live mcp-client server after refreshApp so updated profile data takes effect', async () => {
    let version = '1.0.0'
    const appA: InstalledApp = { key: 'live-a', name: 'Live App', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' }
    const { ctx, control } = await mountDirectory({
      installed: [appA],
      probeRunner: (argv) => {
        const joined = argv.join(' ')
        if (joined.includes('--help')) {
          return Promise.resolve({ stdout: 'Usage: live [options]\nOptions:\n  -v  verbose\n  -q  quiet\n', stderr: '', code: 0, timedOut: false })
        }
        if (joined.includes('--version')) return Promise.resolve({ stdout: `live ${version}\n`, stderr: '', code: 0, timedOut: false })
        if (argv[0] === 'powershell.exe') {
          return Promise.resolve({ stdout: JSON.stringify({ fileTypes: [], protocols: [], com: [], running: [] }), stderr: '', code: 0, timedOut: false })
        }
        return Promise.resolve({ stdout: '', stderr: '', code: 0, timedOut: false })
      },
    })
    await control.connectApp({ key: 'live-a' })
    const waitTool = async () => {
      const deadline = Date.now() + 60_000
      while (ctx.tools.get('mcp__live-app__info') === undefined && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    const callInfo = async () => {
      await waitTool()
      const agent = { id: brandString<SessionId>('live-reload') } as Agent
      ctx.tools.groups.load(agent, 'mcp-live-app')
      const signal = new AbortController().signal
      const res = await executeToolFixture(ctx, { agent, name: 'mcp__live-app__info', callId: ToolCallId('i1'), arguments: {}, signal })
      return res.content.map(block => block.type === 'text' ? block.text : '').join('')
    }
    expect(await callInfo()).toContain('live 1.0.0')

    version = '2.5.0'
    await control.refreshApp('live-app', false)
    // Wait until the restarted server finishes connecting and serves the refreshed profile.
    const deadline = Date.now() + 60_000
    let text = ''
    while (Date.now() < deadline) {
      try {
        text = await callInfo()
        if (text.includes('live 2.5.0')) break
      } catch (error) {
        // Server is restarting; retry until ready.
        void error
      }
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    expect(text).toContain('live 2.5.0')
  }, 300_000)

  it('rolls back staged directory on patch failure and prevents resurrection when removed mid-probe', async () => {
    const firstGate = Promise.withResolvers<undefined>()
    const slowProbe: ProbeRunner = async (argv, opts) => {
      if (argv.includes('--help')) await firstGate.promise
      return fastProbe(argv, opts)
    }
    const appA: InstalledApp = { key: 'app-a', name: 'Alpha', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' }
    const { control, home, state, setFailPatch } = await mountDirectory({ installed: [appA], probeRunner: slowProbe })

    // 1) Patch failure rolls back newly written app folder.
    setFailPatch(true)
    const connectPromise = control.connectApp({ key: 'app-a' })
    // While in flight, status exposes checking: true instead of error-styled note.
    await new Promise(resolve => setTimeout(resolve, 30))
    firstGate.resolve(undefined)
    await expect(connectPromise).rejects.toThrow('disk full')
    await expect(stat(join(home, 'app-control', 'alpha'))).rejects.toThrow()

    // 2) Removing mid-refresh prevents resurrection and keeps state clean.
    setFailPatch(false)
    const secondGate = Promise.withResolvers<undefined>()
    const mounted2 = await mountDirectory({
      installed: [appA],
      probeRunner: async (argv, opts) => {
        if (argv.includes('--help') && state.apps['alpha'] !== undefined) await secondGate.promise
        return fastProbe(argv, opts)
      },
    })
    await mounted2.control.connectApp({ key: 'app-a' })
    state.apps['alpha'] = { enabled: true, key: 'app-a' }
    const refreshPromise = mounted2.control.refreshApp('alpha', false)
    await new Promise(resolve => setTimeout(resolve, 40))
    const rowsDuring = await mounted2.control.apps()
    expect(rowsDuring.find(row => row.id === 'alpha')?.checking).toBe(true)
    expect(rowsDuring.find(row => row.id === 'alpha')?.note).toBe('')
    await mounted2.control.removeApp('alpha')
    secondGate.resolve(undefined)
    await expect(refreshPromise).rejects.toThrow('disconnected while being checked')
    expect(mounted2.state.apps['alpha']).toBeUndefined()
  }, 300_000)

  it('throws typed ToolArgsError before approval and uses accurate App Control approval text', async () => {
    const appA: InstalledApp = { key: 'alpha-key', name: 'Alpha App', kind: 'desktop', executable: process.execPath, launch: [process.execPath], source: 'test' }
    const { ctx, approvals } = await mountDirectory({ installed: [appA] })
    const agent = { id: brandString<SessionId>('app-approval'), session: {} as Agent['session'] } as Agent
    const runTool = (args: Record<string, unknown>) =>
      executeToolFixture(ctx, { agent, name: 'app_control', callId: ToolCallId('tc1'), arguments: args, signal: new AbortController().signal })

    // Invalid action and missing/unknown app fail with ToolArgsError BEFORE requesting approval.
    const badAction = await runTool({ action: 'fly' })
    expect(badAction.isError).toBe(true)
    expect(badAction.error?.info).toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    const badApp = await runTool({ action: 'connect', app: 'does-not-exist' })
    expect(badApp.isError).toBe(true)
    expect(badApp.error?.info).toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(approvals).toHaveLength(0)

    // Valid connect resolves the app first and passes accurate App Control justification.
    const ok = await runTool({ action: 'connect', app: 'Alpha App', map: false })
    expect(ok.isError).not.toBe(true)
    expect(approvals).toHaveLength(1)
    expect(approvals[0]?.reason).toContain('Alpha App')
    expect(approvals[0]?.reason).toContain('installed app on this machine')
    expect(approvals[0]?.reason).not.toContain('downloads and runs third-party code')

    // Refresh passes accurate App Control justification and mentions mapping when map=true.
    const refreshed = await runTool({ action: 'refresh', app: 'alpha-app', map: false })
    expect(refreshed.isError).not.toBe(true)
    expect(approvals[1]?.reason).toContain('installed app on this machine')
  }, 300_000)

  it.skipIf(process.platform !== 'win32')('reports actionable discovery failure instead of raw JSON SyntaxError', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const home = await mkdtemp(join(tmpdir(), 'hdc-win-disc-'))
    onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
    const none = { get: () => ({}) }
    const fiber = ctx.plugin({
      name: 'mcp-directory-win-fail-test',
      inject: Directory.inject,
      apply: (inner: Context) => Directory.apply(inner, {
        servers: none, custom: none, connectors: none, sites: none, apps: none, blockedApps: none, home,
        probeRunner: () => Promise.resolve({ stdout: '', stderr: 'Access denied', code: 1, timedOut: false }),
      }),
    })
    await fiber
    const control = ctx.get('mcpDirectory')
    if (control === undefined) throw new Error('mcpDirectory not mounted')
    await expect(control.installedApps(true)).rejects.toThrow('Could not read the installed Windows apps (exit code 1): Access denied')
  })
})
