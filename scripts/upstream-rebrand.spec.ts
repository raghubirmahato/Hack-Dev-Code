/** Unit tests for `scripts/upstream-rebrand.ts`: exact mapping, exclusions, non-English removal, and idempotence. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  rebrandText,
  rebrandTree,
  renamePathSegment,
  shouldRemovePath,
  stripNonEnglishTypeScript,
} from './upstream-rebrand.ts'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('upstream-rebrand', () => {
  it('rebrands package scopes and product names while preserving libreoffice-kit and DeepSeek provider constants', () => {
    const input = [
      'import { Context } from "@deepseek-ai/cordis"',
      'import kit from "@deepseek-ai/libreoffice-kit"',
      'import kitBin from "@deepseek-ai/libreoffice-kit-win32-x64"',
      'const repo = "https://github.com/deepseek-ai/deepseek-harness.git"',
      'const name = "DeepSeek Harness" // DeepSeekHarness / deepseek_harness / deepseek-harness',
      'const appId = "com.deepseek.dsh"',
      'const link = "dsh://open"',
      'const home = "~/.dsh/sessions"',
      'const unchanged = ["dsh", "DSH_HOME", "deepseek-official", "deepseek-v4-chat", "DEEPSEEK_API_KEY"]',
    ].join('\n')

    const once = rebrandText(input)
    expect(once).toContain('"@hackdevcode/cordis"')
    expect(once).toContain('"@deepseek-ai/libreoffice-kit"')
    expect(once).toContain('"@deepseek-ai/libreoffice-kit-win32-x64"')
    expect(once).toContain('https://github.com/hack-dev-code/hack-dev-code.git')
    expect(once).toContain('"Hack Dev Code" // HackDevCode / hack_dev_code / hack-dev-code')
    expect(once).toContain('"dev.hackdevcode.app"')
    expect(once).toContain('"hackdevcode://open"')
    expect(once).toContain('"~/.hackdevcode/sessions"')
    expect(once).toContain('["dsh", "DSH_HOME", "deepseek-official", "deepseek-v4-chat", "DEEPSEEK_API_KEY"]')

    // Strictly idempotent: running a second time produces identical bytes.
    expect(rebrandText(once)).toBe(once)
  })

  it('identifies non-English files and renames Python module segments deterministically', () => {
    expect(shouldRemovePath('README.zh.md')).toBe(true)
    expect(shouldRemovePath('docs/guide.i18n.yaml')).toBe(true)
    expect(shouldRemovePath('packages/foo/locale/zh.json')).toBe(true)
    expect(shouldRemovePath('packages/foo/locale/en.json')).toBe(false)
    expect(shouldRemovePath('README.md')).toBe(false)

    expect(renamePathSegment('deepseek_harness')).toBe('hack_dev_code')
    expect(renamePathSegment('deepseek_harness_runtime')).toBe('hack_dev_code_runtime')
    expect(renamePathSegment('deepseek-harness-runtime.json')).toBe('hack-dev-code-runtime.json')
    expect(renamePathSegment('dsh-session')).toBe('dsh-session')
  })

  it('strips zh locale constants and registrations via AST while preserving en', () => {
    const settings = "export const LOCALE_IDS = ['zh', 'en'] as const\n"
    expect(stripNonEnglishTypeScript(settings, 'packages/client/locale/src/locale-settings.ts'))
      .toBe("export const LOCALE_IDS = ['en'] as const\n")

    const localesSrc = [
      'export const zh = { hello: "\\u4f60\\u597d" } as const',
      'export const en = { hello: "Hello" } as const',
      'export type Key = keyof typeof zh',
    ].join('\n')
    const strippedLocales = stripNonEnglishTypeScript(localesSrc, 'packages/foo/src/client/locales.ts')
    expect(strippedLocales).not.toContain('const zh =')
    expect(strippedLocales).toContain('export const en = { hello: "Hello" } as const')
    expect(strippedLocales).toContain('export type Key = keyof typeof en')

    const registerSrc = [
      "import { en, NS, zh } from './locales.ts'",
      'ctx.locale.register(NS, { zh, en })',
    ].join('\n')
    const strippedRegister = stripNonEnglishTypeScript(registerSrc, 'packages/foo/src/client/index.ts')
    expect(strippedRegister).toContain("import { en, NS } from './locales.ts'")
    expect(strippedRegister).toContain('ctx.locale.register(NS, { en })')
  })

  it('strips every non-English dictionary when several follow each other', () => {
    const dictionary = (id: string): string =>
      `/** Copy for ${id}. */\nexport const ${id} = {\n  a: '${id}',\n} satisfies Record<keyof typeof zh, string>\n`
    const source = '/** Source. */\nexport const zh = {\n  a: \'zh\',\n}\n\n'
      + '/** English. */\nexport const en = {\n  a: \'en\',\n} satisfies Record<keyof typeof zh, string>\n\n'
      + ['ja', 'es', 'fr', 'de', 'ru', 'pt'].map(dictionary).join('')
      + '\n/** Keys. */\nexport type Key = keyof typeof zh\n'
    const stripped = stripNonEnglishTypeScript(source, 'packages/client/ui-demo/src/client/locales.ts')
    expect(stripped).not.toMatch(/\b(?:zh|ja|es|fr|de|ru|pt)\b/u)
    expect(stripped).toContain("a: 'en'")
    expect(stripped).toContain('export type Key = keyof typeof en')
    expect(stripNonEnglishTypeScript(stripped, 'packages/client/ui-demo/src/client/locales.ts')).toBe(stripped)
  })

  it('rebrands an entire tree deterministically and idempotently while skipping binaries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hdc-rebrand-test-'))
    tempDirs.push(dir)

    mkdirSync(join(dir, 'python', 'sdk', 'src', 'deepseek_harness'), { recursive: true })
    mkdirSync(join(dir, 'packages', 'demo', 'locale'), { recursive: true })
    writeFileSync(
      join(dir, 'python', 'sdk', 'src', 'deepseek_harness', '__init__.py'),
      '"""DeepSeek Harness SDK."""\nclass DeepSeekHarness:\n    pass\n',
      'utf8',
    )
    writeFileSync(join(dir, 'README.zh.md'), 'chinese doc\n', 'utf8')
    writeFileSync(join(dir, 'packages', 'demo', 'locale', 'zh.json'), '{"title":"zh"}\n', 'utf8')
    writeFileSync(join(dir, 'packages', 'demo', 'locale', 'en.json'), '{"title":"DeepSeek Harness"}\n', 'utf8')
    const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x40, 0x64, 0x65, 0x65, 0x70])
    writeFileSync(join(dir, 'icon.png'), binaryBytes)

    const first = rebrandTree(dir)
    expect(first.renamedPaths).toBe(1)
    expect(first.removedFiles).toBe(2)
    expect(first.skippedBinaryFiles).toBe(1)
    expect(existsSync(join(dir, 'README.zh.md'))).toBe(false)
    expect(existsSync(join(dir, 'packages', 'demo', 'locale', 'zh.json'))).toBe(false)
    expect(readFileSync(join(dir, 'python', 'sdk', 'src', 'hack_dev_code', '__init__.py'), 'utf8'))
      .toContain('class HackDevCode:')
    expect(readFileSync(join(dir, 'packages', 'demo', 'locale', 'en.json'), 'utf8'))
      .toBe('{"title":"Hack Dev Code"}\n')
    expect(readFileSync(join(dir, 'icon.png'))).toEqual(binaryBytes)

    // Second run must be a complete no-op (idempotent).
    const second = rebrandTree(dir)
    expect(second.modifiedFiles).toBe(0)
    expect(second.removedFiles).toBe(0)
    expect(second.renamedPaths).toBe(0)
  })
})
