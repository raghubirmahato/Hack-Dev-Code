import { describe, expect, it } from 'vitest'
import { linuxTrayHost, STATUS_NOTIFIER_WATCHER, type RunProgram } from '../src/linux-tray-host.ts'

/** A system with the given programs, each answering with its output or failing. */
function system(answers: Readonly<Record<string, string | Error>>): { run: RunProgram; calls: string[] } {
  const calls: string[] = []
  const run: RunProgram = (file, args) => {
    calls.push([file, ...args].join(' '))
    const answer = answers[file]
    if (answer === undefined) return Promise.reject(Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' }))
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }
  return { run, calls }
}

describe('linuxTrayHost', () => {
  it('asks the session bus with gdbus whether a StatusNotifierItem watcher owns its name', async () => {
    const { run, calls } = system({ gdbus: '(true,)\n' })
    expect(await linuxTrayHost(run)).toBe(true)
    expect(calls).toEqual([
      `gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner ${STATUS_NOTIFIER_WATCHER}`,
    ])
    expect(await linuxTrayHost(system({ gdbus: '(false,)\n' }).run)).toBe(false)
  })

  it('falls back to dbus-send, and counts no answer at all as no tray', async () => {
    const { run, calls } = system({ 'dbus-send': 'method return time=1 sender=org.freedesktop.DBus\n   boolean true\n' })
    expect(await linuxTrayHost(run)).toBe(true)
    expect(calls.map(call => call.split(' ')[0])).toEqual(['gdbus', 'dbus-send'])
    expect(await linuxTrayHost(system({ 'dbus-send': '   boolean false\n' }).run)).toBe(false)
    expect(await linuxTrayHost(system({ gdbus: new Error('timed out'), 'dbus-send': new Error('no bus') }).run)).toBe(false)
    expect(await linuxTrayHost(system({}).run)).toBe(false)
  })
})
