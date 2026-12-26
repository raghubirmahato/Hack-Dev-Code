// @vitest-environment jsdom
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import type { CustomizeInstalledApp } from '@hackdevcode/dsh-api-remotes/client'
import {
  CustomizeRemoteError,
  createAppsController,
  describeFailure,
  normalizeAppKey,
} from '../src/client/apps-store.ts'

function deferred<T>() {
  return Promise.withResolvers<T>()
}

const CALC: CustomizeInstalledApp = {
  key: 'calc',
  name: 'Calculator',
  kind: 'store',
  version: '1.0',
  publisher: 'Microsoft',
  executable: 'C:/Calc.exe',
  description: '',
  connected: '', searchTerms: [], blocked: false,
}

const CODE: CustomizeInstalledApp = {
  key: 'vscode',
  name: 'VS Code',
  kind: 'desktop',
  version: '1.99',
  publisher: 'Microsoft',
  executable: 'C:/Code.exe',
  description: 'Code editor',
  connected: '', searchTerms: [], blocked: false,
}

describe('apps-store', () => {
  it('normalizes app keys and formats every rejection kind safely', () => {
    expect(normalizeAppKey('  Calc.EXE  ')).toBe('calc.exe')
    expect(describeFailure(new CustomizeRemoteError('customize/unavailable', 'Host unavailable'), 'Fallback')).toEqual({
      message: 'Host unavailable',
      code: 'customize/unavailable',
    })
    expect(describeFailure(new Error('probe failed'), 'Fallback')).toEqual({
      message: 'probe failed',
      code: '',
    })
    expect(describeFailure(new Error('   '), 'Fallback')).toEqual({
      message: 'Fallback',
      code: '',
    })
    expect(describeFailure('plain text failure', 'Fallback')).toEqual({
      message: 'plain text failure',
      code: '',
    })
    expect(describeFailure('   ', 'Fallback')).toEqual({
      message: 'Fallback',
      code: '',
    })
    expect(describeFailure({ unexpected: true }, 'Fallback')).toEqual({
      message: 'Fallback',
      code: '',
    })
  })

  it('reads the list again when the page is opened later or after a failure, and keeps the rows on show meanwhile', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const fetch = vi.fn<(refresh: boolean) => Promise<CustomizeInstalledApp[]>>(async () => [])
    const ctrl = createAppsController(fetch)
    ctrl.loadInstalled(false, 'Fallback')
    await vi.advanceTimersByTimeAsync(0)
    ctrl.loadInstalled(false, 'Fallback')
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(121_000)
    fetch.mockRejectedValueOnce(new Error('gone'))
    ctrl.loadInstalled(false, 'Fallback')
    expect(ctrl.state.getSnapshot().installed).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(ctrl.state.getSnapshot().loadError).toBe('gone')
    ctrl.loadInstalled(false, 'Fallback')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('caches installed apps, deduplicates refreshes, retains rows on refresh failure, and drops stale responses', async () => {
    const first = deferred<CustomizeInstalledApp[]>()
    const second = deferred<CustomizeInstalledApp[]>()
    const third = deferred<CustomizeInstalledApp[]>()
    const fetch = vi.fn<(refresh: boolean) => Promise<CustomizeInstalledApp[]>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)

    const ctrl = createAppsController(fetch)

    // Initial load ignores duplicate non-refresh calls while in flight.
    ctrl.loadInstalled(false, 'fallback')
    ctrl.loadInstalled(false, 'fallback')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(ctrl.state.getSnapshot().loading).toBe(true)

    // Explicit refresh supersedes the slow initial load and deduplicates rapid refresh clicks.
    ctrl.loadInstalled(true, 'fallback')
    ctrl.loadInstalled(true, 'fallback')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(true)

    // Newer refresh settles first; older initial load settling later (resolve or reject) is ignored.
    second.resolve([CALC, CODE])
    await vi.waitFor(() => {
      expect(ctrl.state.getSnapshot().loading).toBe(false)
    })
    expect(ctrl.state.getSnapshot().installed).toEqual([CALC, CODE])

    first.resolve([CALC])
    await Promise.resolve()
    expect(ctrl.state.getSnapshot().installed).toEqual([CALC, CODE])

    // Cached list skips subsequent non-refresh loads.
    ctrl.loadInstalled(false, 'fallback')
    expect(fetch).toHaveBeenCalledTimes(2)

    // A failing refresh retains the visible installed list and records code + message.
    ctrl.loadInstalled(true, 'fallback')
    expect(ctrl.state.getSnapshot().installed).toEqual([CALC, CODE])
    third.reject(new CustomizeRemoteError('customize/failed', 'PowerShell timed out'))
    await vi.waitFor(() => {
      expect(ctrl.state.getSnapshot().loading).toBe(false)
    })
    expect(ctrl.state.getSnapshot().installed).toEqual([CALC, CODE])
    expect(ctrl.state.getSnapshot().loadError).toBe('PowerShell timed out')
    expect(ctrl.state.getSnapshot().loadErrorCode).toBe('customize/failed')
  })

  it('ignores stale rejected loads and post-dispose settlements, and tries again after an initial failure only when asked', async () => {
    const slowFail = deferred<CustomizeInstalledApp[]>()
    const fastOk = deferred<CustomizeInstalledApp[]>()
    const initialFail = deferred<CustomizeInstalledApp[]>()
    const afterDispose = deferred<CustomizeInstalledApp[]>()

    const fetch = vi.fn<(refresh: boolean) => Promise<CustomizeInstalledApp[]>>()
      .mockReturnValueOnce(slowFail.promise)
      .mockReturnValueOnce(fastOk.promise)
      .mockReturnValueOnce(afterDispose.promise)
    const ctrl = createAppsController(fetch)

    ctrl.loadInstalled(false, 'fallback')
    ctrl.loadInstalled(true, 'fallback')
    fastOk.resolve([CALC])
    await vi.waitFor(() => { expect(ctrl.state.getSnapshot().installed).toEqual([CALC]) })

    // Stale initial rejection must not set loadError over valid rows.
    slowFail.reject(new Error('old timeout'))
    await Promise.resolve()
    expect(ctrl.state.getSnapshot().loadError).toBe('')

    // Dispose invalidates in-flight refreshes.
    ctrl.loadInstalled(true, 'fallback')
    ctrl.dispose()
    afterDispose.resolve([CODE])
    await Promise.resolve()
    expect(ctrl.state.getSnapshot().installed).toEqual([CALC])

    // A failed load is not repeated by itself; opening the page again tries once more.
    const fetch2 = vi.fn<(refresh: boolean) => Promise<CustomizeInstalledApp[]>>(async () => []).mockReturnValueOnce(initialFail.promise)
    const ctrl2 = createAppsController(fetch2)
    ctrl2.loadInstalled(false, 'fallback')
    initialFail.reject(new Error('failed'))
    await vi.waitFor(() => { expect(ctrl2.state.getSnapshot().loadError).toBe('failed') })
    expect(fetch2).toHaveBeenCalledTimes(1)
    ctrl2.loadInstalled(false, 'fallback')
    expect(fetch2).toHaveBeenCalledTimes(2)
  })

  it('guards per-item concurrency, runs independent items concurrently, supports retry/dismiss, and respects dispose', async () => {
    const ctrl = createAppsController(async () => [])
    const workA = deferred<string | undefined>()
    const workB = deferred<string | undefined>()
    const spyA = vi.fn(() => workA.promise)
    const spyB = vi.fn(() => workB.promise)

    // Same key (case-insensitive) is guarded synchronously; different key runs concurrently.
    ctrl.runAction('Calc', 'connect', 'Calculator', spyA, 'fallback')
    ctrl.runAction(' calc ', 'connect', 'Calculator', spyA, 'fallback')
    ctrl.runAction('vscode', 'toggle', 'VS Code', spyB, 'fallback')
    expect(spyA).toHaveBeenCalledTimes(1)
    expect(spyB).toHaveBeenCalledTimes(1)
    expect(Object.keys(ctrl.state.getSnapshot().pending).sort()).toEqual(['calc', 'vscode'])

    // Silent action (undefined message) clears its own pending key without setting an outcome.
    workB.resolve(undefined)
    await vi.waitFor(() => {
      expect(ctrl.state.getSnapshot().pending['vscode']).toBeUndefined()
    })
    expect(ctrl.state.getSnapshot().pending['calc']).toBeDefined()
    expect(ctrl.state.getSnapshot().outcome).toBeUndefined()

    // Failing action records error outcome and retry callback.
    workA.reject(new CustomizeRemoteError('customize/failed', 'probe crashed'))
    await vi.waitFor(() => {
      expect(ctrl.state.getSnapshot().outcome?.tone).toBe('error')
    })
    expect(ctrl.state.getSnapshot().outcome).toMatchObject({
      tone: 'error',
      text: 'probe crashed',
      code: 'customize/failed',
    })

    // Starting another action clears an existing error outcome; retry re-invokes the failed action.
    const retryWork = deferred<string | undefined>()
    spyA.mockReturnValueOnce(retryWork.promise)
    ctrl.retryOutcome()
    expect(spyA).toHaveBeenCalledTimes(2)
    retryWork.resolve('Connected Calculator.')
    await vi.waitFor(() => {
      expect(ctrl.state.getSnapshot().outcome).toMatchObject({ tone: 'success', text: 'Connected Calculator.' })
    })

    ctrl.dismissOutcome()
    expect(ctrl.state.getSnapshot().outcome).toBeUndefined()

    // Starting a new action while an error outcome is displayed clears that error outcome immediately.
    const failOnce = deferred<string | undefined>()
    ctrl.runAction('fail-key', 'refresh', 'App', () => failOnce.promise, 'fallback')
    failOnce.reject(new Error('boom'))
    await vi.waitFor(() => { expect(ctrl.state.getSnapshot().outcome?.tone).toBe('error') })
    const clearWork = deferred<string | undefined>()
    ctrl.runAction('other-key', 'toggle', 'Other', () => clearWork.promise, 'fallback')
    expect(ctrl.state.getSnapshot().outcome).toBeUndefined()

    // Dispose ignores late resolve and late reject.
    const lateReject = deferred<string | undefined>()
    ctrl.runAction('late-err', 'remove', 'Late', () => lateReject.promise, 'fallback')
    ctrl.dispose()
    clearWork.resolve('ignored')
    lateReject.reject(new Error('ignored'))
    await Promise.resolve()
    expect(ctrl.state.getSnapshot().outcome).toBeUndefined()
  })
})
