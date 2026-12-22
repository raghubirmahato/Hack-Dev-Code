import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP_HOST_RUNTIME_FILES, DESKTOP_PACKAGES_DIR } from '../src/core-package-set.ts'
import {
  assertDesktopHostPackageFiles,
  assertSystemAddon,
  prepareDesktopPackageSet,
  prepareOfficialBundleTarballs,
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'
import { packSystemAddon } from '../scripts/pack-system-addon.ts'
import { packedManifest, tarballFiles, tarExecutable } from '../../../scripts/release/tarball.ts'

function packed(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

describe('desktop package-set selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not select a packaging target when imported as a library', async () => {
    vi.stubEnv('DSH_DESKTOP_TARGET_PLATFORM', 'linux')
    vi.stubEnv('DSH_DESKTOP_TARGET_ARCH', 'x64')
    vi.resetModules()
    await expect(import('../scripts/prepare-package-set.ts')).resolves.toHaveProperty('prepareDesktopPackageSet')
  })

  it('includes only the available internal production closure', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@hackdevcode/dsh', packed('@hackdevcode/dsh', {
        dependencies: { '@hackdevcode/dsh-base': '^1.0.0', external: '^2.0.0' },
        optionalDependencies: { '@hackdevcode/platform-package': '1.0.0', '@hackdevcode/missing-platform': '1.0.0' },
      })],
      ['@hackdevcode/dsh-desktop-host', packed('@hackdevcode/dsh-desktop-host', {
        dependencies: { '@hackdevcode/dsh': '^1.0.0' },
      })],
      ['@hackdevcode/dsh-base', packed('@hackdevcode/dsh-base', {
        peerDependencies: { '@hackdevcode/cordis': '^1.0.0' },
      })],
      ['@hackdevcode/cordis', packed('@hackdevcode/cordis')],
      ['@hackdevcode/platform-package', packed('@hackdevcode/platform-package')],
      ['@hackdevcode/unused', packed('@hackdevcode/unused')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@hackdevcode/cordis',
      '@hackdevcode/dsh',
      '@hackdevcode/dsh-base',
      '@hackdevcode/dsh-desktop-host',
      '@hackdevcode/platform-package',
    ])
  })

  it.each([
    '@hackdevcode/dsh-base', '@hackdevcode/cordis', '@hackdevcode/node-addon-system',
  ])('rejects required prepared package %s absent from the packed release inputs', (dependency) => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@hackdevcode/dsh', packed('@hackdevcode/dsh', {
        dependencies: { [dependency]: '^1.0.0' },
      })],
      ['@hackdevcode/dsh-desktop-host', packed('@hackdevcode/dsh-desktop-host', {
        dependencies: { '@hackdevcode/dsh': '^1.0.0' },
      })],
    ])
    expect(() => selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' })).toThrow(/unpacked package/u)
    expect(() => selectDesktopPackageClosure(new Map([
      ['@hackdevcode/dsh', packed('@hackdevcode/dsh')],
    ]), { platform: 'win32', arch: 'x64' })).toThrow(/omit @hackdevcode\/dsh-desktop-host/u)
  })

  it('leaves independently published Office packages to npm resolution', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@hackdevcode/dsh', packed('@hackdevcode/dsh', {
        dependencies: {
          '@deepseek-ai/libreoffice-kit': '0.0.1',
          '@deepseek-ai/libreoffice-kit-wasm': '0.0.1',
        },
      })],
      ['@hackdevcode/dsh-desktop-host', packed('@hackdevcode/dsh-desktop-host')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@hackdevcode/dsh', '@hackdevcode/dsh-desktop-host',
    ])
  })

  it('requires both Desktop Host and public CLI entries', () => {
    const files = [
      'package/lib/index.js',
      'package/lib/cli.js',
      'package/cordis.patch.yml',
    ]
    expect(() => {
      assertDesktopHostPackageFiles(files)
    }).not.toThrow()
    expect(() => { assertDesktopHostPackageFiles(files.slice(0, 2)) }).toThrow(/cordis\.patch\.yml/u)
    expect(() => {
      assertDesktopHostPackageFiles(files.slice(1))
    }).toThrow(/lib\/index\.js/u)
    expect(() => { assertDesktopHostPackageFiles(files.slice(0, 1)) }).toThrow(/lib\/cli\.js/u)
  })
})

const macProvider = '@hackdevcode/dsh-cua-macos'
const webBundle = '@hackdevcode/dsh-web-app'
const targetManifests = () => new Map<string, PackedDesktopPackage>([
  ['@hackdevcode/dsh', packed('@hackdevcode/dsh', { dependencies: { [webBundle]: '1.0.0' } })],
  ['@hackdevcode/dsh-desktop-host', packed('@hackdevcode/dsh-desktop-host')],
  [webBundle, packed(webBundle, {
    optionalDependencies: { [macProvider]: '1.0.0' }, dependencies: { '@hackdevcode/dsh-cua': '1.0.0' },
  })],
  ['@hackdevcode/dsh-cua', packed('@hackdevcode/dsh-cua')],
  [macProvider, packed(macProvider, { os: ['darwin'] })],
])

it.each([
  ['darwin', 'arm64', true], ['darwin', 'x64', true], ['win32', 'x64', false],
] as const)('selects the CUA native tarball for target %s/%s independently of the host', (platform, arch, included) => {
  const selected = selectDesktopPackageClosure(targetManifests(), { platform, arch }).map(entry => entry.manifest.name)
  expect(selected.includes(macProvider)).toBe(included)
  expect(selected).toContain('@hackdevcode/dsh-cua')
  expect(selected).toContain(webBundle)
})

it.each([
  [{ cpu: ['arm64'] }, false], [{ os: ['!win32'] }, false], [{ os: ['!linux'] }, true],
  [{ os: [] }, true], [{ os: ['any'] }, true], [{ os: ['any', '!win32'] }, false],
  [{ cpu: ['x64'] }, true],
])('honors optional package platform constraints %j', (constraints, included) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })
    .some(entry => entry.manifest.name === macProvider)).toBe(included)
})

it.each([{ os: 'darwin' }, { cpu: [42] }])('rejects malformed platform constraints %j', (constraints) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(() => selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })).toThrow(/has invalid/u)
})

it('copies no macOS tarball into the Windows package set', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-platform-packages-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = join(root, 'inputs')
  mkdirSync(inputs)
  for (const [name, entry] of targetManifests()) {
    const stem = name.replace('@hackdevcode/', '')
    const folder = join(root, stem, 'package')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify(entry.manifest))
    if (name === '@hackdevcode/dsh-desktop-host') {
      for (const file of DESKTOP_HOST_RUNTIME_FILES) {
        mkdirSync(join(folder, file, '..'), { recursive: true })
        writeFileSync(join(folder, file), '')
      }
    }
    execFileSync(tarExecutable(), ['-czf', join(inputs, `${stem}.tgz`), '-C', join(folder, '..'), 'package'])
  }
  const output = join(root, 'output')
  prepareDesktopPackageSet([inputs], output, { platform: 'win32', arch: 'x64' })
  expect(readdirSync(join(output, DESKTOP_PACKAGES_DIR))).not.toContain('dsh-cua-macos.tgz')
  prepareDesktopPackageSet([inputs], output, { platform: 'darwin', arch: 'arm64' })
  expect(readFileSync(join(output, DESKTOP_PACKAGES_DIR, 'dsh-cua-macos.tgz')))
    .toEqual(readFileSync(join(inputs, 'dsh-cua-macos.tgz')))
})

it('stages the on-demand bundle tarballs Desktop installs from', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-official-bundles-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = join(root, 'inputs')
  mkdirSync(inputs)
  for (const name of ['@hackdevcode/dsh-subagent-codex', '@hackdevcode/dsh-unrelated']) {
    const stem = name.replace('@hackdevcode/', 'hackdevcode-')
    const folder = join(root, stem, 'package')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    execFileSync(tarExecutable(), ['-czf', join(inputs, `${stem}-1.0.0.tgz`), '-C', join(folder, '..'), 'package'])
  }
  const output = join(root, 'official-bundles')
  mkdirSync(output)
  writeFileSync(join(output, 'stale.tgz'), '')
  expect(prepareOfficialBundleTarballs([inputs], output, ['@hackdevcode/dsh-subagent-codex']))
    .toEqual(['hackdevcode-dsh-subagent-codex-1.0.0.tgz'])
  expect(readdirSync(output)).toEqual(['hackdevcode-dsh-subagent-codex-1.0.0.tgz'])
  expect(() => prepareOfficialBundleTarballs([inputs], output, ['@hackdevcode/dsh-missing']))
    .toThrow('packed inputs omit on-demand bundle @hackdevcode/dsh-missing')
})

it('refuses a payload whose Sessions could not be locked', () => {
  const entry = '@hackdevcode/node-addon-system'
  expect(() => { assertSystemAddon([entry], { platform: 'linux', arch: 'x64' }) }).toThrow('omit @hackdevcode/node-addon-system-linux-x64')
  expect(() => { assertSystemAddon([entry, `${entry}-linux-x64`], { platform: 'linux', arch: 'x64' }) }).not.toThrow()
  expect(() => { assertSystemAddon([entry], { platform: 'win32', arch: 'x64' }) }).not.toThrow()
})

it('packs the platform package with the binaries that were built', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-system-addon-test-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const source = join(root, 'linux-x64')
  mkdirSync(join(source, 'bin', 'glibc'), { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: '@hackdevcode/addon-linux-x64', version: '1.2.3', scripts: { prepack: 'false' } }))
  const glibc = { kind: 'node-api', libc: 'glibc', path: 'bin/glibc/system.node' }
  writeFileSync(join(source, 'prebuilds.json'), JSON.stringify({ platform: 'linux-x64', binaries: [{ kind: 'static-musl', path: 'bin/landlock-run' }, glibc] }))
  expect(() => packSystemAddon(source, root)).toThrow('has no built Session lock')
  writeFileSync(join(source, glibc.path), 'addon')
  const tarball = packSystemAddon(source, root)
  expect(tarball).toBe(join(root, 'hackdevcode-addon-linux-x64-1.2.3.tgz'))
  expect(tarballFiles(tarball).filter(file => !file.endsWith('/')).sort()).toEqual(['package/bin/glibc/system.node', 'package/package.json', 'package/prebuilds.json'])
  expect(packedManifest(tarball)).not.toHaveProperty('scripts')
})
