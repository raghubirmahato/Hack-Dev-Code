/**
 * `pnpm run start:web`: serve the Web UI through `dsh web`, building the artifacts first when this checkout needs them.
 *
 * A fresh clone has no `lib/` or `apps/web/dist/` trees, and `dsh web` cannot start without them. The artifacts need
 * building when the client build record is missing, no longer matches the artifacts on disk (a build that stopped
 * part way, or files removed since), or was written at another commit (a `git pull` since the last build) whose
 * differences from this one are not all documentation (Markdown, `docs/`, `.github/`, `.agents/`). The
 * record is written last by `pnpm run build:artifacts` and removed when one starts, so a record that matches means a
 * complete build. Edits not yet committed are not detected; run `pnpm run build:artifacts` or `pnpm run dev:web`
 * after changing sources.
 *
 * Usage: `pnpm run start:web [--skip-build] [dsh web arguments]`.
 */

import { spawn, spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { resolve } from 'node:path'
import { readClientBuildRecord, repositoryCommitHash } from './client-build-environment.ts'
import type { ClientBuildRecord } from './client-build-environment.ts'
import { pnpmCommand } from './release/process.ts'
import { runLinuxDesktopSetup } from './linux-desktop-setup.ts'

/**
 * Whether a changed file cannot affect the built artifacts: documentation, repository notes and CI settings.
 * @param path - a repository-relative path with forward slashes.
 * @returns true for such a file.
 */
export function isDocumentation(path: string): boolean {
  return /\.md$/iu.test(path) || /^(?:docs|\.github|\.agents)\//u.test(path)
}

/**
 * Why the artifacts must be built before the Web UI starts.
 * @param readRecord - reads and verifies the client build record; throws when it is missing or stale.
 * @param head - the checkout's short commit, or undefined outside a Git checkout.
 * @param changedFiles - the files changed between two commits, or undefined when Git cannot compare them.
 * @returns the reason, or undefined when the last complete build still describes this checkout.
 */
export function buildReason(
  readRecord: () => ClientBuildRecord,
  head: () => string | undefined,
  changedFiles: (from: string, to: string) => string[] | undefined = () => undefined,
): string | undefined {
  let record: ClientBuildRecord
  try {
    record = readRecord()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  const built = record.environment['DSH_CLIENT_COMMIT_HASH']
  const current = head()
  if (built !== undefined && current !== undefined && built !== current) {
    // A pull that changed only documentation leaves the artifacts as they are.
    const changed = changedFiles(built, current)
    if (changed !== undefined && changed.every(isDocumentation)) return undefined
    return `the artifacts were built at commit ${built} and this checkout is at ${current}`
  }
  return undefined
}

function filesBetween(root: string, from: string, to: string): string[] | undefined {
  const result = spawnSync('git', ['diff', '--name-only', from, to], { cwd: root, encoding: 'utf8' })
  // The built commit may be gone (a rebase or a shallow clone); then nothing can be ruled out.
  if (result.error !== undefined || result.status !== 0) return undefined
  return result.stdout.split('\n').map(line => line.trim()).filter(line => line !== '')
}

/**
 * Split this script's own option from the arguments passed through to `dsh web`.
 * @param args - arguments after the script path.
 * @returns whether to skip the build check, and the `dsh web` arguments.
 */
export function parseStartArguments(args: readonly string[]): { skipBuild: boolean; web: string[] } {
  return { skipBuild: args.includes('--skip-build'), web: args.filter(arg => arg !== '--skip-build') }
}

/**
 * The port `dsh web` will listen on: `--port <n>` or `--port=<n>` among its arguments, else 3080.
 * @param web - the `dsh web` arguments.
 * @returns the port number.
 */
export function webPort(web: readonly string[]): number {
  const index = web.findIndex(arg => arg === '--port' || arg.startsWith('--port='))
  const flag = index === -1 ? undefined : web[index]
  const value = flag === undefined ? undefined : flag.includes('=') ? flag.split('=')[1] : web[index + 1]
  const port = Number(value)
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : 3080
}

/**
 * Whether something already listens on a loopback port.
 * @param port - the port.
 * @returns true when a connection succeeds.
 */
export function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (inUse: boolean): void => { socket.destroy(); resolve(inUse) }
    socket.setTimeout(1000, () => { done(false) })
    socket.once('connect', () => { done(true) })
    socket.once('error', () => { done(false) })
  })
}

function checkoutCommit(root: string): string | undefined {
  try {
    return repositoryCommitHash(root)
  } catch (error) {
    // Outside a Git checkout (an unpacked source archive) there is no commit to compare; the record check still runs.
    void error
    return undefined
  }
}

async function main(): Promise<number> {
  const root = resolve(import.meta.dirname, '..')
  const { skipBuild, web } = parseStartArguments(process.argv.slice(2))
  const commit = checkoutCommit(root)
  const reason = skipBuild
    ? undefined
    : buildReason(() => readClientBuildRecord(root), () => commit, (from, to) => filesBetween(root, from, to))
  if (reason !== undefined) {
    console.log(`start:web: building the artifacts first (${reason}). The first build takes several minutes.`)
    // The build stamps its commit into the client; a source archive has none, so it is built as commit 0000000.
    const env = commit === undefined ? { ...process.env, DSH_CLIENT_COMMIT_HASH: '0000000' } : process.env
    if (commit === undefined) console.log('start:web: this folder is not a Git checkout, so the build is stamped as commit 0000000.')
    const [command, ...prefix] = pnpmCommand()
    const built = spawnSync(command, [...prefix, 'run', 'build:artifacts'], { cwd: root, stdio: 'inherit', env })
    if (built.error !== undefined) throw built.error
    if (built.status !== 0) {
      console.error('start:web: the build failed, so the Web UI was not started. Fix the error above and run pnpm run start:web again.')
      return built.status ?? 1
    }
  }
  const port = webPort(web)
  if (await portInUse(port)) {
    // Usually another Hack Dev Code (another terminal, or the background daemon) is already serving this port.
    console.error(`start:web: port ${String(port)} is already in use, most likely by another Hack Dev Code. Open http://127.0.0.1:${String(port)} `
      + 'if it is yours; otherwise stop it first (Ctrl+C in its terminal, `pkill -f scripts/start-web.ts`, or `hackdev daemon uninstall` for the '
      + 'background daemon), or start this one on another port with `pnpm run start:web -- --port <number>`.')
    return 1
  }
  // Linux Wayland: input without GNOME's Remote Desktop prompt and pre-allowed screenshots, set up once with the password.
  await runLinuxDesktopSetup()
  const child = spawn(process.execPath, ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web', ...web], { cwd: root, stdio: 'inherit' })
  // Ctrl+C reaches the server through the terminal's process group; SIGTERM is addressed to this process alone.
  process.on('SIGINT', () => {})
  process.on('SIGTERM', () => { child.kill('SIGTERM') })
  return new Promise((done, fail) => {
    child.once('error', fail)
    child.once('close', (code, signal) => { done(code ?? (signal === 'SIGINT' ? 130 : 1)) })
  })
}

if (import.meta.main) process.exitCode = await main()
