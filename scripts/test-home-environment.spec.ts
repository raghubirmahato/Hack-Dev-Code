import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { defaultDshHome, resolveDshHome } from '../packages/util/home-paths/src/index.ts'
import { isolateHome } from './test-home-environment.ts'

it('runs every suite on a home below the temporary folder, not on the person\'s own', () => {
  expect(resolveDshHome().startsWith(tmpdir())).toBe(true)
  expect(resolveDshHome()).not.toBe(defaultDshHome())
})

it('replaces an ambient home and drops the name that would win over what a suite sets', () => {
  const env: NodeJS.ProcessEnv = { HACKDEVCODE_HOME: '/real', DSH_HOME: '/real' }
  const home = isolateHome(env)
  expect(env).toEqual({ DSH_HOME: home })
})
