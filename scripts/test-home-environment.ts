/**
 * Keep every Vitest process away from the person's own Hack Dev Code home.
 *
 * The default home holds real Sessions, credentials and, when the background service is installed, the address of a
 * running Host. A suite that reads it depends on the machine: the desktop startup suite once attached itself to the
 * developer's running service and waited for its own fake Host forever.
 *
 * Only `DSH_HOME` is set. `HACKDEVCODE_HOME` would win over the `DSH_HOME` that many suites set for themselves, so an
 * ambient value of it is removed. The folder is not created: "nothing there yet" is the state of a new installation.
 * @module
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Point one environment at a home of its own.
 * @param env - the environment to change.
 * @returns the home that suites now see.
 */
export function isolateHome(env: NodeJS.ProcessEnv): string {
  const home = join(tmpdir(), 'hackdev-test-home', String(process.pid))
  Reflect.deleteProperty(env, 'HACKDEVCODE_HOME')
  env.DSH_HOME = home
  return home
}

isolateHome(process.env)
