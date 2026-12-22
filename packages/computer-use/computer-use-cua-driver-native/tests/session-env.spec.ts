import { afterEach, describe, expect, it, vi } from 'vitest'
import { adoptDesktopSession, parseSessionEnvironment, waitForDesktopSession } from '../src/session-env.ts'

const GNOME = [
  'HOME=/home/me', 'DISPLAY=:0', 'WAYLAND_DISPLAY=wayland-0', 'XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.A1',
  'XDG_CURRENT_DESKTOP=GNOME', 'XDG_SESSION_TYPE=wayland', 'DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus', '',
].join('\n')

afterEach(() => { vi.useRealTimers() })

describe('the desktop session of a Host that was not started from it', () => {
  it('reads the desktop variables only, and skips quoted values', () => {
    expect(parseSessionEnvironment(`${GNOME}DISPLAY=$'odd\\n'\nPATH=/bin`)).toEqual({
      DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XAUTHORITY: '/run/user/1000/.mutter-Xwaylandauth.A1',
      XDG_CURRENT_DESKTOP: 'GNOME', XDG_SESSION_TYPE: 'wayland', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    })
  })

  it('completes an environment without a display and replaces the session type of an SSH login', async () => {
    const env: Record<string, string | undefined> = { XDG_SESSION_TYPE: 'tty', XDG_RUNTIME_DIR: '/run/user/1000', PATH: '/bin' }
    expect(await adoptDesktopSession(env, () => Promise.resolve(GNOME))).toBe(true)
    expect(env).toMatchObject({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland', PATH: '/bin' })
  })

  it('leaves an environment with a display alone', async () => {
    const run = vi.fn(() => Promise.resolve(GNOME))
    const env = { DISPLAY: ':7' }
    expect(await adoptDesktopSession(env, run)).toBe(true)
    expect(run).not.toHaveBeenCalled()
    expect(env).toEqual({ DISPLAY: ':7' })
  })

  it('reports no desktop without a user manager or without a graphical login', async () => {
    const env = { XDG_RUNTIME_DIR: '/run/user/1000' }
    expect(await adoptDesktopSession(env, () => Promise.reject(new Error('no bus')))).toBe(false)
    expect(await adoptDesktopSession(env, () => Promise.resolve('HOME=/home/me\n'))).toBe(false)
    expect(env).toEqual({ XDG_RUNTIME_DIR: '/run/user/1000' })
  })

  it('waits for a desktop that starts later, and stops when asked', async () => {
    vi.useFakeTimers()
    const run = vi.fn(() => Promise.resolve(run.mock.calls.length < 4 ? '' : GNOME))
    const found = waitForDesktopSession({ XDG_RUNTIME_DIR: '/r' }, run, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(await found).toBe(true)
    expect(run).toHaveBeenCalledTimes(4)

    const stop = new AbortController()
    const never = waitForDesktopSession({ XDG_RUNTIME_DIR: '/r' }, () => Promise.resolve(''), stop.signal)
    await vi.advanceTimersByTimeAsync(20_000)
    stop.abort()
    expect(await never).toBe(false)
  })
})
