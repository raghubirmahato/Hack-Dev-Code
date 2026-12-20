import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { YDOTOOL_SOCKET_PATH, ensureLinuxDesktopPermissions, setupScript } from '../src/linux-permissions.ts'
import type { SetupRunner } from '../src/linux-permissions.ts'

const WAYLAND = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }

describe('Linux desktop permission setup', () => {
  let dir = ''
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hdc-linux-perm-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const recorder = (pkexec: () => Promise<string>): { calls: string[][]; run: SetupRunner } => {
    const calls: string[][] = []
    return { calls, run: async (file, args) => { calls.push([file, ...args]); return file === 'pkexec' ? pkexec() : '' } }
  }

  it('does nothing off Linux or outside Wayland', async () => {
    const { calls, run } = recorder(async () => '')
    expect(await ensureLinuxDesktopPermissions({ platform: 'win32', env: WAYLAND, markerPath: join(dir, 'm'), run })).toBe('not-applicable')
    expect(await ensureLinuxDesktopPermissions({ platform: 'linux', env: { DISPLAY: ':0' }, markerPath: join(dir, 'm'), run })).toBe('not-applicable')
    expect(calls).toEqual([])
  })

  it('uses a running service without asking for the password, and allows screenshots', async () => {
    const env: NodeJS.ProcessEnv = { ...WAYLAND }
    const { calls, run } = recorder(async () => { throw new Error('not asked') })
    expect(await ensureLinuxDesktopPermissions({ platform: 'linux', env, markerPath: join(dir, 'm'), run, socketExists: () => true })).toBe('ready')
    expect(env['YDOTOOL_SOCKET']).toBe(YDOTOOL_SOCKET_PATH)
    expect(calls.map(call => call[0])).toEqual(['gdbus'])
    expect(calls[0]).toContain('org.freedesktop.impl.portal.PermissionStore.SetPermission')
  })

  it('asks once through pkexec and points ydotool at the new service', async () => {
    const env: NodeJS.ProcessEnv = { ...WAYLAND }
    let socket = false
    const { calls, run } = recorder(async () => { socket = true; return 'HACKDEV_SETUP_DONE\n' })
    const outcome = await ensureLinuxDesktopPermissions({ platform: 'linux', env, markerPath: join(dir, 'm'), run, socketExists: () => socket, uid: 1000, gid: 1000 })
    expect(outcome).toBe('set-up')
    expect(env['YDOTOOL_SOCKET']).toBe(YDOTOOL_SOCKET_PATH)
    const pkexec = calls.find(call => call[0] === 'pkexec')
    expect(pkexec?.slice(1, 3)).toEqual(['sh', '-c'])
    expect(pkexec?.[3]).toContain('--socket-own=1000:1000')
  })

  it('remembers a cancelled password for a week, but not a missing password dialog', async () => {
    const markerPath = join(dir, 'cua', 'linux-permissions.json')
    const cancel = recorder(async () => { throw Object.assign(new Error('dismissed'), { code: 126 }) })
    expect(await ensureLinuxDesktopPermissions({ platform: 'linux', env: { ...WAYLAND }, markerPath, run: cancel.run, socketExists: () => false, now: () => 1000 })).toBe('declined')
    expect(JSON.parse(await readFile(markerPath, 'utf8'))).toEqual({ declinedAt: 1000 })
    const again = recorder(async () => 'HACKDEV_SETUP_DONE')
    expect(await ensureLinuxDesktopPermissions({ platform: 'linux', env: { ...WAYLAND }, markerPath, run: again.run, socketExists: () => false, now: () => 2000 })).toBe('resting')
    expect(again.calls.some(call => call[0] === 'pkexec')).toBe(false)
    const noAgent = recorder(async () => { throw Object.assign(new Error('no agent'), { code: 127 }) })
    expect(await ensureLinuxDesktopPermissions({ platform: 'linux', env: { ...WAYLAND }, markerPath: join(dir, 'other.json'), run: noAgent.run, socketExists: () => false })).toBe('unavailable')
  })

  it('writes a service whose socket belongs to the person', () => {
    const script = setupScript(1000, 1000)
    expect(script).toContain('/etc/systemd/system/hackdev-ydotoold.service')
    expect(script).toContain(`--socket-path=${YDOTOOL_SOCKET_PATH}`)
    expect(script).toContain('--socket-perm=0600')
    expect(script).toContain('systemctl enable --now hackdev-ydotoold.service')
  })
})
