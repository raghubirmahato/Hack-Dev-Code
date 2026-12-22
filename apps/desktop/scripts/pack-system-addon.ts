/**
 * Pack the `native/system` platform package for a Desktop build. The packages are not on npm under this product's names,
 * and an optional dependency that cannot be found is skipped without a word: the app then starts but cannot lock a
 * Session, so it cannot run one.
 *
 * The tarball carries the binaries this machine built. A release declares more (the other libc's addon and the Landlock
 * launcher, which need musl-gcc); without the launcher, Linux sandboxing uses bubblewrap.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { capture } from '../../../scripts/release/process.ts'
import { tarExecutable } from '../../../scripts/release/tarball.ts'
import type { PrebuiltBinary } from './flock-entry.ts'

/**
 * Pack one platform package with the binaries it has.
 * @param source - the platform package's directory.
 * @param destination - existing directory for the tarball.
 * @returns the tarball's path.
 */
export function packSystemAddon(source: string, destination: string): string {
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as Record<string, unknown> & { name: string; version: string }
  const prebuilds = JSON.parse(readFileSync(join(source, 'prebuilds.json'), 'utf8')) as { platform: string; binaries: PrebuiltBinary[] }
  const binaries = prebuilds.binaries.filter(binary => existsSync(join(source, binary.path)))
  // Electron runs on glibc, so on Linux only that addon will do.
  if (!binaries.some(binary => binary.kind === 'node-api' && (binary.libc === undefined || binary.libc === 'glibc'))) {
    throw new Error(`desktop system addon: ${manifest.name} has no built Session lock; run pnpm run build:native-system on ${prebuilds.platform}`)
  }
  const { scripts: _scripts, ...published } = manifest
  const staging = mkdtempSync(join(tmpdir(), 'desktop-system-addon-'))
  try {
    const root = join(staging, 'package')
    mkdirSync(root)
    writeFileSync(join(root, 'package.json'), `${JSON.stringify(published, undefined, 2)}\n`)
    writeFileSync(join(root, 'prebuilds.json'), `${JSON.stringify({ ...prebuilds, binaries }, undefined, 2)}\n`)
    for (const binary of binaries) {
      mkdirSync(dirname(join(root, binary.path)), { recursive: true })
      cpSync(join(source, binary.path), join(root, binary.path))
    }
    if (existsSync(join(source, 'LICENSE'))) cpSync(join(source, 'LICENSE'), join(root, 'LICENSE'))
    const tarball = join(destination, `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`)
    capture(tarExecutable(), ['-czf', tarball, '-C', staging, 'package'])
    return tarball
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function main(): void {
  const { values } = parseArgs({ options: { out: { type: 'string' }, target: { type: 'string' } }, allowPositionals: false })
  if (values.out === undefined || values.target === undefined) throw new Error('desktop system addon: --out and --target are required')
  const root = resolve(import.meta.dirname, '..', '..', '..')
  const tarball = packSystemAddon(join(root, 'native', 'system', 'packages', values.target), resolve(root, values.out))
  console.log(`desktop system addon: packed ${tarball}`)
}

if (import.meta.main) main()
