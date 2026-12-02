/** Keyless SIGTERM regression for Agent cancellation during Web teardown. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { resolveExampleLaunch } from '@hackdevcode/dsh-loader-smoke'
import { scanZstdFrames } from '@hackdevcode/dsh-session-persistence-jsonl/src/zstd.ts'

/**
 * The event types a session's saved log holds, in order.
 * @param home - the DSH home the Host saved sessions under.
 * @param sessionId - the session to read.
 * @returns event types, or an empty list when no log was saved.
 */
async function persistedEventTypes(home: string, sessionId: string): Promise<string[]> {
  const files = (await readdir(join(home, 'sessions'), { recursive: true }))
    .map(String)
    .filter(path => path.includes(sessionId) && /session\.v\d+\.jsonl(?:\.zstd)?$/u.test(path))
  const types: string[] = []
  for (const file of files) {
    const raw = await readFile(join(home, 'sessions', file))
    // A Zstandard log holds one frame per save; decompress them all.
    const text = file.endsWith('.zstd')
      ? scanZstdFrames(raw).frames.map(frame => zstdDecompressSync(raw.subarray(frame.start, frame.end)).toString('utf8')).join('')
      : raw.toString('utf8')
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      const record = JSON.parse(line) as { type?: unknown; event?: { type?: unknown } }
      const type = record.event?.type ?? record.type
      if (typeof type === 'string') types.push(type)
    }
  }
  return types
}

it.each([
  { state: 'idle', cancelFirst: false },
  { state: 'running', cancelFirst: false },
  { state: 'idle', cancelFirst: true },
  { state: 'running', cancelFirst: true },
])('preserves Agent cleanup during Web shutdown ($state, cancel first: $cancelFirst)', { retry: 0 }, async ({ state, cancelFirst }) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-agent-shutdown-'))
  try {
    const patch = join(root, 'shutdown.patch.yml')
    const resultPath = join(root, 'result.json')
    const interrupt = join(root, 'interrupt')
    await writeFile(patch, [
      '- id: hmr',
      '  disabled: true',
      '- id: session-title-llm',
      '  disabled: true',
      '- insert:',
      `    - name: ${JSON.stringify(new URL('./fixtures/agent-shutdown.mjs', import.meta.url).href)}`,
      `      config: ${JSON.stringify({ root, result: resultPath, interrupt, running: state === 'running', cancelFirst })}`,
      '',
    ].join('\n'))
    const launch = resolveExampleLaunch({
      srcBin: fileURLToPath(new URL('../src/bin.ts', import.meta.url)),
      tsconfigPath: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)),
      configArgs: ['--profile', 'web', '--patch', patch, '--no-open', '--port', '0'],
      env: {
        DSH_HOME: join(root, '.dsh'),
        DSH_AGENTS_HOME: join(root, '.agents'),
        DSH_TELEMETRY_DISABLED: '1',
      },
    })
    const child = execa(launch.command, launch.args, {
      cwd: root, env: launch.env, stdin: 'pipe',
      timeout: 90_000, killSignal: 'SIGKILL', reject: false,
    })
    const lines = createInterface({ input: child.stdout })
    try {
      const ready = Promise.withResolvers<undefined>()
      lines.on('line', (line) => {
        if (line === 'agent-shutdown: ready') ready.resolve(undefined)
      })
      await Promise.race([
        ready.promise,
        child.then((result) => { throw new Error(`Web exited before readiness: ${result.stderr}`) }),
      ])
      if (process.platform === 'win32') await writeFile(interrupt, '')
      else child.kill('SIGTERM')
      const result = await child
      expect(result.timedOut, result.stderr).toBe(false)
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stderr).not.toMatch(/dsh: fatal|projection registration is not active/u)
      const evidence: unknown = JSON.parse(await readFile(resultPath, 'utf8'))
      expect(evidence).toMatchObject({
        abortHandled: 1,
        status: 'idle',
        nextStep: [],
        nextTurn: [],
        cancelled: [
          { data: { target: 'next-step', removedCount: 1 } },
          { data: { target: 'next-turn', removedCount: 1 } },
        ],
      })
      if (state === 'running') {
        expect(evidence).toMatchObject({
          lastEvent: { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: cancelFirst ? 'parent' : 'disposed' } } } },
        })
        // The final turn/end is saved, not only held in memory, so a resumed session starts from a closed turn.
        expect(await persistedEventTypes(join(root, '.dsh'), 'shutdown-fixture')).toContain('turn/end')
        expect((await persistedEventTypes(join(root, '.dsh'), 'shutdown-fixture')).at(-1)).not.toBe('turn/start')
      }
    } finally {
      lines.close()
      child.kill('SIGKILL')
      await child
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
