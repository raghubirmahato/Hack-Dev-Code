import { describe, expect, it } from 'vitest'
import type { ClientBuildRecord } from './client-build-environment.ts'
import { createServer } from 'node:net'
import { buildReason, isDocumentation, parseStartArguments, portInUse, webPort } from './start-web.ts'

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

  it('skips the build when only documentation changed since the built commit', () => {
    const docs = () => ['README.md', 'docs/tool-catalog.md', '.github/workflows/ci.yml', '.agents/notes/a.txt']
    expect(buildReason(record('abc1234'), () => 'def5678', docs)).toBeUndefined()
    const source = () => ['README.md', 'packages/mcp/mcp-directory/src/index.ts']
    expect(buildReason(record('abc1234'), () => 'def5678', source)).toContain('built at commit abc1234')
    // When Git cannot compare the commits, the build runs.
    expect(buildReason(record('abc1234'), () => 'def5678', () => undefined)).toContain('built at commit abc1234')
    expect(isDocumentation('packages/x/README.md')).toBe(true)
    expect(isDocumentation('docsite/index.ts')).toBe(false)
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

describe('start:web port check', () => {
  it('reads the port from the web arguments', () => {
    expect(webPort([])).toBe(3080)
    expect(webPort(['--port', '3195'])).toBe(3195)
    expect(webPort(['--no-open', '--port=4000'])).toBe(4000)
    expect(webPort(['--port', 'nope'])).toBe(3080)
  })

  it('tells a port something listens on from a free one', async () => {
    const server = createServer()
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as { port: number }).port
    expect(await portInUse(port)).toBe(true)
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    expect(await portInUse(port)).toBe(false)
  })
})
