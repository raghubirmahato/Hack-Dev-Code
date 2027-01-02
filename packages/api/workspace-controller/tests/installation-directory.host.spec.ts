import { describe, expect, it } from 'vitest'
import { insideInstallationDirectory, validateInstallationDirectory } from '../src/installation-directory.ts'

describe('installation directory', () => {
  it.each([
    ['the directory itself', 'D:\\Hack Dev Code', true],
    ['the directory with a trailing separator', 'D:\\Hack Dev Code\\', true],
    ['a child', 'D:\\Hack Dev Code\\workspace', true],
    ['a nested child spelled in another letter case', 'd:\\Hack Dev Code\\Projects\\Demo', true],
    ['a child whose name starts with two dots', 'D:\\Hack Dev Code\\..cache', true],
    ['a sibling whose name starts with the directory name', 'D:\\Hack Dev Code Projects\\demo', false],
    ['the parent', 'D:\\', false],
    ['a path that leaves the directory again', 'D:\\Hack Dev Code\\..\\projects', false],
    ['another drive', 'E:\\Hack Dev Code\\workspace', false],
    ['a network share', '\\\\server\\share\\Hack Dev Code', false],
    ['a path that is not absolute', 'Hack Dev Code\\workspace', false],
  ] as const)('judges %s by Windows path rules', (_case, path, inside) => {
    expect(insideInstallationDirectory(path, 'D:\\Hack Dev Code')).toBe(inside)
  })

  it('accepts only a fully qualified Windows path as the configured directory', () => {
    expect(() => { validateInstallationDirectory('D:\\Hack Dev Code') }).not.toThrow()
    expect(() => { validateInstallationDirectory('\\\\server\\share\\Hack Dev Code') }).not.toThrow()
    for (const directory of ['relative', 'C:relative', '\\rooted', '/opt/dsh']) {
      expect(() => { validateInstallationDirectory(directory) }).toThrow('fully qualified Windows path')
    }
  })
})
