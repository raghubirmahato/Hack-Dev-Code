import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { ToolCallId } from '@hackdevcode/dsh-llm'
import { linuxBackend, registerDisplayTools, windowsBackend } from '../src/displays.ts'
import type { DisplayBackend } from '../src/displays.ts'
import { assertSafeOpenTarget, namesApp } from '../src/open-target.ts'

describe('assertSafeOpenTarget', () => {
  it.each([
    ['ms-msdt:/id PCWDiagnostic /skip force', 'ms-msdt:'],
    ['MS-MSDT:/id PCWDiagnostic', 'ms-msdt:'],
    ['   ms-msdt:/id PCWDiagnostic  ', 'ms-msdt:'],
    ['search-ms:query=passwords&crumb=location:%5C%5Cevil.example%5Cshare', 'search-ms:'],
    ['  SEARCH-MS:query=test', 'search-ms:'],
    ['search:query=secrets', 'search:'],
    ['Search:query=secrets', 'search:'],
    ['ms-officecmd:{"LocalSyncClient":true}', 'ms-officecmd:'],
    ['MS-OfficeCmd:foo', 'ms-officecmd:'],
    ['ms-appinstaller:?source=https://evil.example/app.appinstaller', 'ms-appinstaller:'],
    ['mshta:https://evil.example/payload.hta', 'mshta:'],
    ['  MSHTA:vbscript:Close()', 'mshta:'],
    ['vbscript:MsgBox(1)', 'vbscript:'],
    ['VBScript:Execute("x")', 'vbscript:'],
    ['javascript:alert(1)', 'javascript:'],
    ['  JavaScript:alert(1)', 'javascript:'],
    ['jscript:alert(1)', 'jscript:'],
    ['ecmascript:alert(1)', 'ecmascript:'],
    ['livescript:alert(1)', 'livescript:'],
    ['data:text/html,<script>alert(1)</script>', 'data:'],
    ['mhtml:https://evil.example/a.mht!x', 'mhtml:'],
    ['ms-its:C:\\temp\\a.chm::/a.htm', 'ms-its:'],
    ['its:C:\\temp\\a.chm::/a.htm', 'its:'],
    ['ms-itss:C:\\temp\\a.chm::/a.htm', 'ms-itss:'],
    ['mk:@MSITStore:C:\\temp\\a.chm::/a.htm', 'mk:'],
    ['hcp://services/subsite?node=TopLevelBucket_1', 'hcp:'],
    ['wscript:foo.vbs', 'wscript:'],
    ['cscript:foo.vbs', 'cscript:'],
    ['powershell:Get-Process', 'powershell:'],
    ['pwsh:Get-Process', 'pwsh:'],
    ['cmd:/c calc', 'cmd:'],
  ])('refuses exploit or script protocol handler %s', (input, expectedScheme) => {
    expect(() => assertSafeOpenTarget(input)).toThrow(expectedScheme)
    expect(() => assertSafeOpenTarget(input)).toThrow(/open it yourself/i)
  })

  it.each([
    'mshta',
    '  MSHTA  ',
    'mshta.exe',
    'MSHTA.EXE',
    'C:\\Windows\\System32\\mshta.exe',
    'C:/Windows/SysWOW64/mshta.exe',
    'mshta https://evil.example/payload.hta',
    'C:\\Users\\me\\Downloads\\payload.hta',
    '  ./payload.HTA  ',
    'file:///C:/Users/me/payload.hta',
    'file:///C:/Windows/System32/mshta.exe',
  ])('refuses mshta launcher and .hta target %s', (input) => {
    expect(() => assertSafeOpenTarget(input)).toThrow(/mshta/i)
    expect(() => assertSafeOpenTarget(input)).toThrow(/open it yourself/i)
  })

  it.each([
    '\\\\host\\share\\secret.txt',
    '  \\\\192.168.1.5\\c$\\file.docx',
    '//host/share/doc.pdf',
    '  //evil.example/share',
    '/\\host\\share',
    '\\/host/share',
    '\\\\?\\UNC\\host\\share\\file.txt',
  ])('refuses UNC or network path %s', (input) => {
    expect(() => assertSafeOpenTarget(input)).toThrow(/NTLM/i)
    expect(() => assertSafeOpenTarget(input)).toThrow(/open it yourself/i)
  })

  it.each([
    'file://evil.example/share/doc.txt',
    '  FILE://10.0.0.5/share/doc.txt',
    'file://127.0.0.1/c$/secret.txt',
    'file://[::1]/share/doc.txt',
    'file:////evil.example/share/doc.txt',
    'file:///\\\\evil.example\\share\\doc.txt',
    'file:\\\\evil.example\\share\\doc.txt',
    'file:///%5c%5cevil.example/share/doc.txt',
  ])('refuses non-local or UNC-smuggled file:// URL %s', (input) => {
    expect(() => assertSafeOpenTarget(input)).toThrow(/NTLM/i)
    expect(() => assertSafeOpenTarget(input)).toThrow(/open it yourself/i)
  })

  it('knows the plain name of an app from a file, folder or address', () => {
    for (const name of ['Settings', 'Visual Studio Code', 'gnome-control-center']) expect(namesApp(name, 'linux')).toBe(true)
    for (const target of ['notes.txt', '/home/me', 'C:\\x', 'https://example.com', 'ms-settings:display', 'src']) expect(namesApp(target === 'src' ? import.meta.dirname : target, 'linux')).toBe(false)
    expect(namesApp('cmd', 'win32')).toBe(false)
  })

  it('refuses empty targets and targets containing control characters', () => {
    expect(() => assertSafeOpenTarget('   ')).toThrow(/non-empty/i)
    expect(() => assertSafeOpenTarget('java\tscript:alert(1)')).toThrow(/control characters/i)
    expect(() => assertSafeOpenTarget('ms-\nmsdt:/id PCWDiagnostic')).toThrow(/control characters/i)
    expect(() => assertSafeOpenTarget('C:\\temp\\a\0.txt')).toThrow(/control characters/i)
  })

  it.each([
    ['http://example.com', 'http://example.com'],
    ['https://example.com/docs?q=mshta', 'https://example.com/docs?q=mshta'],
    ['  https://example.com/path  ', 'https://example.com/path'],
    ['mailto:alice@example.com', 'mailto:alice@example.com'],
    ['ms-settings:display', 'ms-settings:display'],
    ['MS-SETTINGS:bluetooth', 'MS-SETTINGS:bluetooth'],
    ['vscode://file/c:/repo/README.md', 'vscode://file/c:/repo/README.md'],
    ['tel:+1-555-0100', 'tel:+1-555-0100'],
    ['file:///C:/Users/me/notes.txt', 'file:///C:/Users/me/notes.txt'],
    ['file:///home/user/notes.txt', 'file:///home/user/notes.txt'],
    ['file://localhost/C:/Users/me/notes.txt', 'file://localhost/C:/Users/me/notes.txt'],
    ['  file://LOCALHOST/etc/hosts  ', 'file://LOCALHOST/etc/hosts'],
    ['file:/home/user/notes.txt', 'file:/home/user/notes.txt'],
    ['C:\\Users\\me\\notes.txt', 'C:\\Users\\me\\notes.txt'],
    ['C:/Users/me/mshta-notes.txt', 'C:/Users/me/mshta-notes.txt'],
    ["C:\\it's here", "C:\\it's here"],
    ['/home/user/report.pdf', '/home/user/report.pdf'],
    ['docs/readme.md', 'docs/readme.md'],
    ['./notes.txt', './notes.txt'],
  ])('allows safe target %s', (input, expected) => {
    expect(assertSafeOpenTarget(input)).toBe(expected)
  })
})

describe('desktop_open and backend.open enforcement', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('refuses dangerous targets before invoking Windows Start-Process or Linux xdg-open', async () => {
    const winScripts: string[] = []
    const win = windowsBackend(async (script) => { winScripts.push(script); return '' })
    await expect(win.open('  MS-MSDT:/id PCWDiagnostic')).rejects.toThrow(/ms-msdt:/i)
    await expect(win.open('\\\\evil.example\\share\\a.txt')).rejects.toThrow(/NTLM/i)
    await expect(win.open('file://evil.example/share/a.txt')).rejects.toThrow(/NTLM/i)
    expect(winScripts).toEqual([])

    const linuxCalls: string[][] = []
    const linux = linuxBackend(async (file, args) => { linuxCalls.push([file, ...args]); return '' }, { DISPLAY: ':0' })
    await expect(linux.open('javascript:alert(1)')).rejects.toThrow(/javascript:/i)
    await expect(linux.open('file://10.0.0.5/share/a.txt')).rejects.toThrow(/NTLM/i)
    expect(linuxCalls).toEqual([])
  })

  it('refuses dangerous targets in desktop_open and desktop_sequence without touching the backend', async () => {
    const opened: string[] = []
    const launched: string[] = []
    const backend: DisplayBackend = {
      list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
      capture: async () => ({ width: 1, height: 1, scale: 1 }),
      pointer: async () => {},
      drag: async () => {},
      scroll: async () => {},
      keys: async () => {},
      type: async () => {},
      windows: async () => [],
      window: async () => {},
      open: async (target) => { opened.push(target) },
      readText: async () => '',
      pressButton: async () => {},
      holdKeys: async () => {},
      place: async () => {},
      launch: async (app) => { launched.push(app); return `Started ${app}` },
      close: () => {},
    }
    registerDisplayTools(ctx, backend)

    const call = (name: string, args: Record<string, unknown>) =>
      executeToolFixture(ctx, { name, callId: ToolCallId('open-test'), arguments: args, signal: new AbortController().signal })

    const refusedTool = await call('desktop_open', { target: '  MS-MSDT:/id PCWDiagnostic' })
    expect(refusedTool.isError).toBe(true)
    expect(JSON.stringify(refusedTool.content)).toMatch(/ms-msdt:/i)
    expect(JSON.stringify(refusedTool.content)).toMatch(/open it yourself/i)

    const refusedUnc = await call('desktop_open', { target: '\\\\evil.example\\share\\file.txt' })
    expect(refusedUnc.isError).toBe(true)
    expect(JSON.stringify(refusedUnc.content)).toMatch(/NTLM/i)

    const refusedApp = await call('desktop_open', { app: 'mshta' })
    expect(refusedApp.isError).toBe(true)
    expect(JSON.stringify(refusedApp.content)).toMatch(/mshta/i)

    const refusedSeq = await call('desktop_sequence', {
      steps: [{ action: 'open', target: 'file://evil.example/share/x' }],
    })
    expect(refusedSeq.isError).toBe(true)
    expect(JSON.stringify(refusedSeq.content)).toMatch(/NTLM/i)

    expect(opened).toEqual([])
    expect(launched).toEqual([])

    const allowedTool = await call('desktop_open', { target: '  ms-settings:display  ' })
    expect(allowedTool.isError).toBeFalsy()
    const allowedSeq = await call('desktop_sequence', {
      steps: [{ action: 'open', target: 'https://example.com' }],
    })
    expect(allowedSeq.isError).toBeFalsy()
    expect(opened).toEqual(['ms-settings:display', 'https://example.com'])
    // Opening waits for a window, which this desktop never shows.
  }, 30_000)
})
