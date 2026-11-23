import { describe, expect, it } from 'vitest'
import type { ClientBuildRecord } from './client-build-environment.ts'
import { buildReason, parseStartArguments } from './start-web.ts'

function record(commit: string | undefined): () => ClientBuildRecord {
  return () => ({
    formatVersion: 1,
    environment: commit === undefined ? {} : { DSH_CLIENT_COMMIT_HASH: commit },
    artifacts: { fileCount: 1, sha256: '0'.repeat(64) },
  })
}

describe('start:web build check', () => {
  it('builds when the record is missing or no longer matches the artifacts', () => {
    const missing = () => { throw new Error('client build record .dsh-build/client-build-environment.json is missing') }
    expect(buildReason(missing, () => 'abc1234')).toContain('is missing')
  })

  it('builds when the artifacts were built at another commit', () => {
    expect(buildReason(record('abc1234'), () => 'def5678')).toBe('the artifacts were built at commit abc1234 and this checkout is at def5678')
  })

  it('starts at once when the last complete build is of this commit, or no commit can be compared', () => {
    expect(buildReason(record('abc1234'), () => 'abc1234')).toBeUndefined()
    expect(buildReason(record('abc1234'), () => undefined)).toBeUndefined()
    expect(buildReason(record(undefined), () => 'abc1234')).toBeUndefined()
  })

  it('keeps its own option out of the dsh web arguments', () => {
    expect(parseStartArguments(['--skip-build', '--port', '3090'])).toEqual({ skipBuild: true, web: ['--port', '3090'] })
    expect(parseStartArguments(['--no-open'])).toEqual({ skipBuild: false, web: ['--no-open'] })
  })
})
