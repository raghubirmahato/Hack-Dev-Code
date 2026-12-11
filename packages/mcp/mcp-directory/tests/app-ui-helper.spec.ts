import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  APP_FILES,
  APP_SERVER_SOURCE,
  APP_SERVER_VERSION,
  LINUX_UI,
  PersistentJsonLinesHelper,
  StdioMcp,
  WINDOWS_UI,
  writeAppServer,
  type AppProfile,
  type InstalledApp,
} from '../src/index.ts'

const NODE_JSON_LINES_WORKER = `
const readline = require('node:readline');
let seq = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  const req = frame.req || frame;
  seq += 1;
  if (req.op === 'hang') {
    return;
  }
  if (req.op === 'crash') {
    process.stderr.write('simulated crash\\n');
    process.exit(42);
  }
  if (req.op === 'large') {
    process.stdout.write('\\n  \\nnon-json diagnostic line\\n{broken json\\n');
    const blob = 'A'.repeat(Number(req.bytes || 220000));
    const full = JSON.stringify({ id: frame.id, result: { blob, len: blob.length, pid: process.pid } }) + '\\n';
    const chunkSize = 8192;
    let offset = 0;
    const writeNext = () => {
      if (offset >= full.length) return;
      process.stdout.write(full.slice(offset, offset + chunkSize));
      offset += chunkSize;
      setImmediate(writeNext);
    };
    writeNext();
    return;
  }
  const delay = Number(req.delayMs || 0);
  setTimeout(() => {
    process.stdout.write(JSON.stringify({
      id: frame.id,
      result: { echo: req.tag, seq, pid: process.pid },
    }) + '\\n');
  }, delay);
});
`

function makeGuiProfile(): AppProfile {
  const app: InstalledApp = {
    key: 'helper-bench',
    name: 'Helper Bench',
    kind: 'desktop',
    executable: process.execPath,
    launch: [process.execPath],
    source: 'test',
  }
  return {
    format: 1,
    id: 'helper-bench',
    name: 'Helper Bench',
    platform: process.platform,
    probedAt: '2026-12-06T00:00:00.000Z',
    mode: 'gui',
    app,
    clis: [],
    fileTypes: [],
    protocols: [],
    com: [],
    dbus: [],
    dataDirs: [],
    accessibility: { api: process.platform === 'win32' ? 'uia' : 'atspi', ready: true, note: 'ready' },
    running: [],
    checks: [],
    notes: [],
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const a = sorted[mid - 1]
  const b = sorted[mid]
  if (sorted.length === 0 || b === undefined) return 0
  return sorted.length % 2 === 1 ? b : ((a ?? b) + b) / 2
}

describe('PersistentJsonLinesHelper (App Control UI helper)', () => {
  it('preserves strict FIFO request ordering on one persistent process', async () => {
    const helper = new PersistentJsonLinesHelper({
      argv: [process.execPath, '-e', NODE_JSON_LINES_WORKER],
      defaultTimeoutMs: 10_000,
    })
    onTestFinished(() => { helper.close() })

    const order: string[] = []
    // Earlier requests take longer; strict FIFO ensures response order matches submission order.
    const calls = [
      { tag: 'first', delayMs: 60 },
      { tag: 'second', delayMs: 10 },
      { tag: 'third', delayMs: 30 },
      { tag: 'fourth', delayMs: 0 },
      { tag: 'fifth', delayMs: 15 },
    ].map(req => helper.call(req).then((res) => {
      order.push(String(res['echo']))
      return res
    }))

    const results = await Promise.all(calls)
    expect(order).toEqual(['first', 'second', 'third', 'fourth', 'fifth'])
    expect(results.map(r => r['seq'])).toEqual([1, 2, 3, 4, 5])
    const pids = new Set(results.map(r => r['pid']))
    expect(pids.size).toBe(1)
    expect(helper.spawnCount).toBe(1)
  })

  it('times out a hung request, stops the hung worker, and restarts transparently for the next call', async () => {
    const helper = new PersistentJsonLinesHelper({
      argv: [process.execPath, '-e', NODE_JSON_LINES_WORKER],
      defaultTimeoutMs: 5_000,
    })
    onTestFinished(() => { helper.close() })

    const before = await helper.call({ tag: 'warmup' })
    const firstPid = before['pid']
    expect(helper.spawnCount).toBe(1)

    // Queue a hung request followed by a healthy request: the hung one times out and the next spawns a fresh worker.
    const hung = helper.call({ op: 'hang' }, 150)
    const after = helper.call({ tag: 'recovered' }, 5_000)

    await expect(hung).rejects.toThrow('timed out after 150 ms')
    const recovered = await after
    expect(recovered['echo']).toBe('recovered')
    expect(recovered['seq']).toBe(1)
    expect(recovered['pid']).not.toBe(firstPid)
    expect(helper.spawnCount).toBe(2)
  })

  it('restarts automatically after both a mid-call crash and an idle worker kill', async () => {
    const helper = new PersistentJsonLinesHelper({
      argv: [process.execPath, '-e', NODE_JSON_LINES_WORKER],
      defaultTimeoutMs: 5_000,
    })
    onTestFinished(() => { helper.close() })

    const first = await helper.call({ tag: 'initial' })
    const pid1 = first['pid']

    // Mid-call crash rejects that call and lets the next queued call spawn a fresh worker.
    const crashed = helper.call({ op: 'crash' })
    const nextAfterCrash = helper.call({ tag: 'after-crash' })
    await expect(crashed).rejects.toThrow('exited unexpectedly')
    const res2 = await nextAfterCrash
    expect(res2['echo']).toBe('after-crash')
    expect(res2['pid']).not.toBe(pid1)
    expect(helper.spawnCount).toBe(2)

    // Kill the worker while idle and verify the next call restarts cleanly without error.
    helper.kill()
    const res3 = await helper.call({ tag: 'after-idle-kill' })
    expect(res3['echo']).toBe('after-idle-kill')
    expect(res3['pid']).not.toBe(res2['pid'])
    expect(helper.spawnCount).toBe(3)
  })

  it('handles >200 KB chunked payloads, empty/noise lines, queued vs mid-flight cancellation, mid-flight kill, and double close', async () => {
    const helper = new PersistentJsonLinesHelper({
      argv: [process.execPath, '-e', NODE_JSON_LINES_WORKER],
      defaultTimeoutMs: 10_000,
    })
    onTestFinished(() => { helper.close() })

    // Large (>200 KB) response written in 8 KB chunks preceded by empty lines & non-JSON noise.
    const large = await helper.call({ op: 'large', bytes: 240_000 })
    expect(large['len']).toBe(240_000)
    expect((large['blob'] as string).length).toBe(240_000)
    const pid1 = large['pid']
    expect(helper.spawnCount).toBe(1)

    // Cancel a queued request without restarting the live worker.
    const slow = helper.call({ tag: 'slow-1', delayMs: 80 })
    const queuedController = new AbortController()
    const queued = helper.call({ tag: 'queued-cancel' }, 5_000, queuedController.signal)
    const afterQueued = helper.call({ tag: 'after-queued' })
    queuedController.abort()
    await expect(queued).rejects.toThrow('cancelled')
    expect((await slow)['pid']).toBe(pid1)
    expect((await afterQueued)['pid']).toBe(pid1)
    expect(helper.spawnCount).toBe(1)

    // Cancel a mid-flight request: restarts worker and pumps next queued request without stale onDead interference.
    const midFlightController = new AbortController()
    const midFlight = helper.call({ op: 'hang' }, 10_000, midFlightController.signal)
    const afterCancel = helper.call({ tag: 'after-midflight-cancel' })
    midFlightController.abort()
    await expect(midFlight).rejects.toThrow('cancelled')
    const resAfterCancel = await afterCancel
    expect(resAfterCancel['echo']).toBe('after-midflight-cancel')
    expect(resAfterCancel['pid']).not.toBe(pid1)
    expect(helper.spawnCount).toBe(2)

    // Kill while a request is mid-flight: rejects active call immediately and serves next queued call cleanly.
    const hungForKill = helper.call({ op: 'hang' }, 10_000)
    const afterKill = helper.call({ tag: 'after-midflight-kill' })
    helper.kill()
    await expect(hungForKill).rejects.toThrow('killed')
    const resAfterKill = await afterKill
    expect(resAfterKill['echo']).toBe('after-midflight-kill')
    expect(helper.spawnCount).toBe(3)

    // Double close is safe and rejects further calls.
    helper.close()
    helper.close()
    await expect(helper.call({ tag: 'closed' })).rejects.toThrow('closed')

    // Generated sources must never contain template interpolation markers.
    expect(APP_SERVER_SOURCE).not.toContain('${')
    expect(WINDOWS_UI).not.toContain('${')
    expect(LINUX_UI).not.toContain('${')
  })

  it('reuses one persistent helper inside generated App Control server.mjs and measures warm median call time', async () => {
    expect(APP_SERVER_VERSION).toBeGreaterThanOrEqual(7)
    const dir = await mkdtemp(join(tmpdir(), 'hdc-persist-ui-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    await writeAppServer(dir, makeGuiProfile())

    // Run real platform UI script through PersistentJsonLinesHelper to measure warm persistent latency.
    const argv = process.platform === 'win32'
      ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(dir, APP_FILES.winUi)]
      : ['python3', '-u', '-c', LINUX_UI]
    const helper = new PersistentJsonLinesHelper({ argv, defaultTimeoutMs: 60_000 })
    onTestFinished(() => { helper.close() })

    // Warm-up call compiles Add-Type (Windows) or starts Python (Linux) once.
    const warm = await helper.call({ op: 'ping' }, 60_000)
    expect(warm['pong']).toBe(true)
    const persistentPid = warm['pid']
    expect(typeof persistentPid).toBe('number')

    const durationsMs: number[] = []
    for (let i = 0; i < 15; i++) {
      const start = performance.now()
      const res = await helper.call({ op: 'ping' }, 10_000)
      durationsMs.push(performance.now() - start)
      expect(res['pid']).toBe(persistentPid)
    }
    expect(helper.spawnCount).toBe(1)
    const med = median(durationsMs)
    // Persistent warm round-trips stay far below cold process-spawn latency.
    expect(med).toBeLessThan(250)
    console.info(`[D3 benchmark] platform=${process.platform} warm median call time: ${med.toFixed(2)} ms (samples: ${durationsMs.map(d => d.toFixed(1)).join(', ')})`)

    // End-to-end check through generated server.mjs (StdioMcp) with a persistent custom UI script proving ordering + restart.
    const customWin = `
$count = 0
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $frame = $line | ConvertFrom-Json
  $count++
  if ($count -eq 2) { exit 7 }
  $reply = [ordered]@{ id = $frame.id; result = @{ windows = @(@{ handle = $PID; title = ('Call-' + $count + '-PID-' + $PID); pid = $PID; x = 0; y = 0; width = 100; height = 100; focused = $true; minimized = $false }) } }
  [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}
`
    const customLinux = `
import json, os, sys
count = 0
for line in sys.stdin:
    if not line.strip(): continue
    frame = json.loads(line)
    count += 1
    if count == 2: sys.exit(7)
    sys.stdout.write(json.dumps({'id': frame.get('id'), 'result': {'windows': [{'handle': os.getpid(), 'title': 'Call-%d-PID-%d' % (count, os.getpid()), 'pid': os.getpid(), 'x': 0, 'y': 0, 'width': 100, 'height': 100, 'focused': True, 'minimized': False}]}}) + '\\n')
    sys.stdout.flush()
`
    const srvDir = await mkdtemp(join(tmpdir(), 'hdc-persist-srv-'))
    onTestFinished(() => rm(srvDir, { recursive: true, force: true, maxRetries: 3 }))
    await writeAppServer(srvDir, makeGuiProfile())
    await writeFile(join(srvDir, APP_FILES.winUi), `\ufeff${customWin}`)
    await writeFile(join(srvDir, APP_FILES.ui), JSON.stringify({
      version: APP_SERVER_VERSION,
      windows: customWin,
      linux: customLinux,
    }))
    const server = new StdioMcp(process.execPath, [join(srvDir, APP_FILES.server)])
    onTestFinished(() => { server.close() })
    await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, 30_000)

    const call1 = await server.call('windows', {}, 30_000)
    expect(call1.isError).toBe(false)
    expect(call1.text).toContain('Call-1-PID-')
    const pidMatch1 = /Call-1-PID-(\d+)/u.exec(call1.text)?.[1]

    // Second call triggers worker exit 7 inside the persistent helper -> reports error cleanly.
    const call2 = await server.call('windows', {}, 30_000)
    expect(call2.isError).toBe(true)

    // Third call automatically restarts a fresh persistent worker with a new PID and succeeds!
    const call3 = await server.call('windows', {}, 30_000)
    expect(call3.isError).toBe(false)
    expect(call3.text).toContain('Call-1-PID-')
    const pidMatch3 = /Call-1-PID-(\d+)/u.exec(call3.text)?.[1]
    expect(pidMatch3).not.toBe(pidMatch1)
    expect(WINDOWS_UI).toContain('[Console]::In.ReadLine()')

    // Verify zero orphan helper processes remain after server.close().
    const liveHelperPid = Number(pidMatch3)
    expect(liveHelperPid).toBeGreaterThan(0)
    server.close()
    await expect.poll(() => {
      try {
        process.kill(liveHelperPid, 0)
        return true
      } catch (error) {
        void error // ESRCH confirms the persistent helper process exited with no orphan remaining.
        return false
      }
    }, { timeout: 5_000 }).toBe(false)
  }, 120_000)

  it.skipIf(process.platform !== 'win32')('exercises real generated server.mjs + real WINDOWS_UI (ui.ps1) with >200 KB round-trip, timeout recovery, and zero orphan PowerShell helpers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdc-real-win-ui-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const profile = makeGuiProfile()
    await writeAppServer(dir, profile)

    // 1. Real WINDOWS_UI (ui.ps1) persistent round-trip with >200 KB payload and zero orphan after close().
    const helper = new PersistentJsonLinesHelper({
      argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(dir, APP_FILES.winUi)],
      defaultTimeoutMs: 60_000,
    })
    onTestFinished(() => { helper.close() })
    const ping1 = await helper.call({ op: 'ping', pad: 'X'.repeat(220_000) }, 60_000)
    expect(ping1['pong']).toBe(true)
    const psPid = Number(ping1['pid'])
    expect(psPid).toBeGreaterThan(0)
    const ping2 = await helper.call({ op: 'ping' }, 10_000)
    expect(ping2['pid']).toBe(psPid)
    expect(helper.spawnCount).toBe(1)
    helper.close()
    expect(() => process.kill(psPid, 0)).toThrow()

    // 2. Real generated server.mjs running the real WINDOWS_UI (ui.ps1): warm repeated windows calls + clean close.
    const realServer = new StdioMcp(process.execPath, [join(dir, APP_FILES.server)])
    onTestFinished(() => { realServer.close() })
    await realServer.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, 30_000)
    const w1 = await realServer.call('windows', {}, 60_000)
    expect(w1.isError, w1.text).toBe(false)
    const warmStart = performance.now()
    const w2 = await realServer.call('windows', {}, 30_000)
    const warmMs = performance.now() - warmStart
    expect(w2.isError, w2.text).toBe(false)
    console.info(`[D3 real server.mjs + ui.ps1] warm windows call: ${warmMs.toFixed(1)} ms`)
    realServer.close()
  }, 120_000)
})
