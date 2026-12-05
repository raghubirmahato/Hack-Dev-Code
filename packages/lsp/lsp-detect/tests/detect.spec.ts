import { statSync } from 'node:fs'
import { isAbsolute, posix, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { detectLanguageServers } from '../src/index.ts'

/** Fake filesystem backed by an explicit set of regular file paths. */
function fakeFs(files: readonly string[], caseInsensitive = false): (filePath: string) => boolean {
  const entries = new Set(caseInsensitive ? files.map(file => file.toLowerCase()) : files)
  return filePath => entries.has(caseInsensitive ? filePath.toLowerCase() : filePath)
}

describe('detectLanguageServers', () => {
  it('detects all five language servers on a POSIX layout and returns exact lsp-stdio shapes', () => {
    const workspaceRoot = '/work/app'
    const files = [
      '/work/app/node_modules/.bin/typescript-language-server',
      '/work/app/node_modules/typescript/lib/tsserver.js',
      '/usr/local/bin/typescript-language-server',
      '/usr/local/lib/node_modules/typescript/lib/tsserver.js',
      '/usr/local/bin/pyright-langserver',
      '/usr/local/bin/basedpyright-langserver',
      '/home/dev/go/bin/gopls',
      '/home/dev/.cargo/bin/rust-analyzer',
      '/usr/bin/clangd',
    ]

    const servers = detectLanguageServers({
      workspaceRoot,
      platform: 'linux',
      pathEnv: '/usr/local/bin:/home/dev/go/bin:/home/dev/.cargo/bin:/usr/bin',
      fileExists: fakeFs(files),
    })

    expect(Object.keys(servers).sort()).toEqual(['cpp', 'go', 'python', 'rust', 'typescript'])

    // Workspace node_modules/.bin and node_modules/typescript win over PATH/global installs.
    expect(servers['typescript']).toEqual({
      command: '/work/app/node_modules/.bin/typescript-language-server',
      args: ['--stdio'],
      extensionToLanguage: {
        '.ts': 'typescript',
        '.tsx': 'typescriptreact',
        '.mts': 'typescript',
        '.cts': 'typescript',
        '.js': 'javascript',
        '.jsx': 'javascriptreact',
        '.mjs': 'javascript',
        '.cjs': 'javascript',
      },
      initializationOptions: {
        tsserver: { fallbackPath: '/work/app/node_modules/typescript/lib/tsserver.js' },
      },
    })

    // pyright-langserver wins over basedpyright-langserver when both exist.
    expect(servers['python']).toEqual({
      command: '/usr/local/bin/pyright-langserver',
      args: ['--stdio'],
      extensionToLanguage: { '.py': 'python', '.pyi': 'python' },
    })
    expect(servers['go']).toEqual({
      command: '/home/dev/go/bin/gopls',
      args: [],
      extensionToLanguage: { '.go': 'go' },
    })
    expect(servers['rust']).toEqual({
      command: '/home/dev/.cargo/bin/rust-analyzer',
      args: [],
      extensionToLanguage: { '.rs': 'rust' },
    })
    expect(servers['cpp']).toEqual({
      command: '/usr/bin/clangd',
      args: [],
      extensionToLanguage: { '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.hpp': 'cpp', '.cc': 'cpp' },
    })

    // Only servers that need initializationOptions/configuration include them, and no extensions collide.
    const seenExtensions = new Set<string>()
    for (const [id, entry] of Object.entries(servers)) {
      expect(posix.isAbsolute(entry.command)).toBe(true)
      expect(Object.hasOwn(entry, 'configuration')).toBe(false)
      if (id !== 'typescript') expect(Object.hasOwn(entry, 'initializationOptions')).toBe(false)
      for (const ext of Object.keys(entry.extensionToLanguage)) {
        expect(ext.startsWith('.')).toBe(true)
        expect(ext).toBe(ext.toLowerCase())
        expect(seenExtensions.has(ext)).toBe(false)
        seenExtensions.add(ext)
      }
    }
  })

  it('resolves Windows executables via PATHEXT, strips quoted PATH entries, and ignores extensionless shims', () => {
    const workspaceRoot = 'C:\\work\\project'
    const files = [
      // Bare POSIX shim in node_modules/.bin must be skipped on Windows in favor of .CMD/.cmd.
      'C:\\work\\project\\node_modules\\.bin\\typescript-language-server',
      'C:\\work\\project\\node_modules\\.bin\\typescript-language-server.CMD',
      'C:\\work\\project\\node_modules\\typescript\\lib\\tsserver.js',
      'C:\\Python312\\Scripts\\basedpyright-langserver.exe',
      'C:\\Users\\dev\\go\\bin\\gopls.exe',
      'C:\\Users\\dev\\.cargo\\bin\\rust-analyzer.exe',
      'C:\\Program Files\\LLVM\\bin\\clangd.exe',
    ]

    const servers = detectLanguageServers({
      workspaceRoot,
      platform: 'win32',
      pathEnv: 'C:\\Python312\\Scripts;C:\\Users\\dev\\go\\bin;C:\\Users\\dev\\.cargo\\bin;"C:\\Program Files\\LLVM\\bin"',
      pathExt: '.COM;.EXE;.BAT;.CMD',
      fileExists: fakeFs(files),
    })

    expect(servers['typescript']).toEqual({
      command: 'C:\\work\\project\\node_modules\\.bin\\typescript-language-server.CMD',
      args: ['--stdio'],
      extensionToLanguage: {
        '.ts': 'typescript',
        '.tsx': 'typescriptreact',
        '.mts': 'typescript',
        '.cts': 'typescript',
        '.js': 'javascript',
        '.jsx': 'javascriptreact',
        '.mjs': 'javascript',
        '.cjs': 'javascript',
      },
      initializationOptions: {
        tsserver: { fallbackPath: 'C:\\work\\project\\node_modules\\typescript\\lib\\tsserver.js' },
      },
    })
    expect(servers['python']?.command).toBe('C:\\Python312\\Scripts\\basedpyright-langserver.exe')
    expect(servers['python']?.args).toEqual(['--stdio'])
    expect(servers['go']?.command).toBe('C:\\Users\\dev\\go\\bin\\gopls.exe')
    expect(servers['rust']?.command).toBe('C:\\Users\\dev\\.cargo\\bin\\rust-analyzer.exe')
    expect(servers['cpp']?.command).toBe('C:\\Program Files\\LLVM\\bin\\clangd.exe')

    for (const entry of Object.values(servers)) {
      expect(win32.isAbsolute(entry.command)).toBe(true)
    }
  })

  it('honors Windows PATHEXT precedence and finds global npm typescript beside the binary', () => {
    const files = [
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\typescript-language-server.cmd',
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\typescript-language-server.exe',
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\typescript\\lib\\tsserver.js',
    ]

    const cmdFirst = detectLanguageServers({
      workspaceRoot: 'C:\\empty-workspace',
      platform: 'win32',
      pathEnv: 'C:\\Users\\dev\\AppData\\Roaming\\npm',
      pathExt: '.CMD;.EXE',
      fileExists: fakeFs(files),
    })
    expect(cmdFirst['typescript']?.command).toBe('C:\\Users\\dev\\AppData\\Roaming\\npm\\typescript-language-server.cmd')
    expect(cmdFirst['typescript']?.initializationOptions).toEqual({
      tsserver: { fallbackPath: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\typescript\\lib\\tsserver.js' },
    })

    const exeFirst = detectLanguageServers({
      workspaceRoot: 'C:\\empty-workspace',
      platform: 'win32',
      pathEnv: 'C:\\Users\\dev\\AppData\\Roaming\\npm',
      pathExt: '.EXE;.CMD',
      fileExists: fakeFs(files),
    })
    expect(exeFirst['typescript']?.command).toBe('C:\\Users\\dev\\AppData\\Roaming\\npm\\typescript-language-server.exe')
  })

  it('omits typescript when typescript-language-server exists without a resolvable typescript package', () => {
    const servers = detectLanguageServers({
      workspaceRoot: '/work/no-ts',
      platform: 'linux',
      pathEnv: '/usr/local/bin',
      fileExists: fakeFs(['/usr/local/bin/typescript-language-server', '/usr/local/bin/gopls']),
    })

    expect(servers['typescript']).toBeUndefined()
    expect(servers['go']?.command).toBe('/usr/local/bin/gopls')
  })

  it('finds monorepo ancestor node_modules/.bin and node_modules/typescript on POSIX', () => {
    const files = [
      '/repo/node_modules/.bin/typescript-language-server',
      '/repo/node_modules/typescript/lib/tsserver.js',
    ]

    const servers = detectLanguageServers({
      workspaceRoot: '/repo/packages/app/src',
      platform: 'linux',
      pathEnv: '',
      fileExists: fakeFs(files),
    })

    expect(servers['typescript']?.command).toBe('/repo/node_modules/.bin/typescript-language-server')
    expect(servers['typescript']?.initializationOptions).toEqual({
      tsserver: { fallbackPath: '/repo/node_modules/typescript/lib/tsserver.js' },
    })
  })

  it('skips non-executable POSIX files and returns an empty record when nothing is installed', () => {
    const files = ['/usr/bin/gopls', '/opt/bin/gopls']
    const servers = detectLanguageServers({
      platform: 'linux',
      pathEnv: '/usr/bin:/opt/bin',
      fileExists: fakeFs(files),
      isExecutable: filePath => filePath === '/opt/bin/gopls',
    })
    expect(servers['go']?.command).toBe('/opt/bin/gopls')

    const empty = detectLanguageServers({
      workspaceRoot: '/nonexistent',
      platform: 'linux',
      pathEnv: '',
      fileExists: () => false,
    })
    expect(empty).toEqual({})
  })

  it('finds the repository\'s own node_modules/.bin/typescript-language-server without relying on PATH', () => {
    const lspStdioDir = resolve(fileURLToPath(new URL('../../lsp-stdio', import.meta.url)))
    const servers = detectLanguageServers({
      workspaceRoot: lspStdioDir,
      pathEnv: '',
    })

    const ts = servers['typescript']
    expect(ts).toBeDefined()
    expect(isAbsolute(ts!.command)).toBe(true)
    expect(statSync(ts!.command).isFile()).toBe(true)
    expect(ts!.command.toLowerCase()).toContain('typescript-language-server')
    expect(ts!.args).toEqual(['--stdio'])
    expect(ts!.extensionToLanguage['.ts']).toBe('typescript')
    expect(ts!.extensionToLanguage['.tsx']).toBe('typescriptreact')
    expect(ts!.extensionToLanguage['.js']).toBe('javascript')
    const tsserverPath = (ts!.initializationOptions as { tsserver?: { fallbackPath?: string } } | undefined)?.tsserver?.fallbackPath
    expect(typeof tsserverPath).toBe('string')
    expect(isAbsolute(tsserverPath!)).toBe(true)
    expect(statSync(tsserverPath!).isFile()).toBe(true)
  })
})
