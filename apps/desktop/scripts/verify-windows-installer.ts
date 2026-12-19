/** Test every Windows installer's embedded archive so a payload damaged while it was compressed never ships. */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Run `7za t` on each `.exe` installer in the artifacts directory. The NSIS stub reports a damaged
 * payload only at install time, as "Installer integrity check has failed", so this catches it at build time.
 * 7-Zip exits 1 for warnings such as the stub's trailing data, and 2 or more for a data error.
 * @param artifactsRoot - Directory holding the installers electron-builder wrote.
 * @throws when the bundled 7za is missing, or an installer's archive fails its test.
 */
export function verifyWindowsInstallers(artifactsRoot: string): void {
  const tool = join(artifactsRoot, '.nsis-directory-installer', '7za.exe')
  if (!existsSync(tool)) throw new Error(`desktop package: cannot test installers; ${tool} is missing`)
  const installers = readdirSync(artifactsRoot).filter(name => name.endsWith('.exe') && !name.includes('__uninstaller'))
  for (const name of installers) {
    const result = spawnSync(tool, ['t', join(artifactsRoot, name)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (result.error !== undefined) throw new Error(`desktop package: cannot test ${name}`, { cause: result.error })
    if (result.status === null || result.status >= 2) {
      const errors = `${result.stdout}\n${result.stderr}`.split(/\r?\n/u).filter(line => /error/iu.test(line)).slice(0, 5).join('; ')
      throw new Error(`desktop package: installer archive is damaged: ${name} (7za exit ${String(result.status)}: ${errors}); rebuild it`)
    }
    process.stderr.write(`desktop package: installer archive tested: ${name}\n`)
  }
}
