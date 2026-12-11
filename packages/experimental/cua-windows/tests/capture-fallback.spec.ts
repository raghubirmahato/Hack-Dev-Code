/**
 * Tests for Windows screenshot capture fallback (`wgc-hardware` -> `wgc-warp` -> `print-window`)
 * and verification of the native C# `WindowCapture.cs` WARP + `PrintWindow` implementation.
 */
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCaptureFallback, WINDOWS_CAPTURE_METHODS } from '../src/capture-fallback.ts'

describe('Windows capture fallback chain', () => {
  it('keeps hardware WGC first, then WARP software D3D11, then PrintWindow', async () => {
    expect(WINDOWS_CAPTURE_METHODS).toEqual(['wgc-hardware', 'wgc-warp', 'print-window'])
    const tried: string[] = []
    const warp = await runCaptureFallback({
      'wgc-hardware': () => { tried.push('wgc-hardware'); return Promise.reject(new Error('DXGI_ERROR_UNSUPPORTED')) },
      'wgc-warp': () => { tried.push('wgc-warp'); return Promise.resolve('warp-png') },
      'print-window': () => { tried.push('print-window'); return Promise.resolve('gdi-png') },
    })
    expect(warp).toEqual({ method: 'wgc-warp', value: 'warp-png' })
    expect(tried).toEqual(['wgc-hardware', 'wgc-warp'])

    tried.length = 0
    const gdi = await runCaptureFallback({
      'wgc-hardware': () => { tried.push('wgc-hardware'); return Promise.reject(new Error('no hw')) },
      'wgc-warp': () => { tried.push('wgc-warp'); return Promise.reject(new Error('no wgc')) },
      'print-window': () => { tried.push('print-window'); return Promise.resolve('gdi-png') },
    })
    expect(gdi).toEqual({ method: 'print-window', value: 'gdi-png' })
    expect(tried).toEqual(['wgc-hardware', 'wgc-warp', 'print-window'])
  })

  it('does not fall back on WINDOW_CHANGED, CANCELLED, or aborted signals', async () => {
    const windowChanged = Object.assign(new Error('resized'), { code: 'WINDOW_CHANGED' })
    await expect(runCaptureFallback({
      'wgc-hardware': () => Promise.reject(windowChanged),
      'wgc-warp': () => Promise.resolve('should-not-run'),
      'print-window': () => Promise.resolve('should-not-run'),
    })).rejects.toBe(windowChanged)

    const cancelled = Object.assign(new Error('cancelled'), { code: 'CANCELLED' })
    await expect(runCaptureFallback({
      'wgc-hardware': () => Promise.reject(cancelled),
      'wgc-warp': () => Promise.resolve('should-not-run'),
      'print-window': () => Promise.resolve('should-not-run'),
    })).rejects.toBe(cancelled)

    const controller = new AbortController()
    controller.abort(new Error('stop'))
    let ran = false
    await expect(runCaptureFallback({
      'wgc-hardware': () => { ran = true; return Promise.resolve('nope') },
      'wgc-warp': () => Promise.resolve('nope'),
      'print-window': () => Promise.resolve('nope'),
    }, controller.signal)).rejects.toThrow('stop')
    expect(ran).toBe(false)

    const midFlight = new AbortController()
    let warpRan = false
    await expect(runCaptureFallback({
      'wgc-hardware': () => { midFlight.abort(); return Promise.reject(new Error('aborted-mid-flight')) },
      'wgc-warp': () => { warpRan = true; return Promise.resolve('nope') },
      'print-window': () => Promise.resolve('nope'),
    }, midFlight.signal)).rejects.toThrow('aborted-mid-flight')
    expect(warpRan).toBe(false)

    // Also reject if signal aborts while a handler resolves with a stale bitmap.
    const resolvedAfterAbort = new AbortController()
    await expect(runCaptureFallback({
      'wgc-hardware': () => { resolvedAfterAbort.abort(new Error('late-abort')); return Promise.resolve('stale') },
      'wgc-warp': () => Promise.resolve('nope'),
      'print-window': () => Promise.resolve('nope'),
    }, resolvedAfterAbort.signal)).rejects.toThrow('late-abort')
  })

  it('rethrows the last backend error when all backends fail', async () => {
    const finalError = new Error('print-window failed')
    await expect(runCaptureFallback({
      'wgc-hardware': () => Promise.reject(new Error('hw failed')),
      'wgc-warp': () => Promise.reject(new Error('warp failed')),
      'print-window': () => Promise.reject(finalError),
    })).rejects.toBe(finalError)
  })

  it('implements D3D_DRIVER_TYPE_WARP and PrintWindow fallback in native WindowCapture.cs', async () => {
    const csPath = join(resolve(import.meta.dirname, '..'), 'native/entry/WindowCapture.cs')
    const cs = await readFile(csPath, 'utf8')
    expect(cs).toContain('D3D_DRIVER_TYPE_HARDWARE = 1')
    expect(cs).toContain('D3D_DRIVER_TYPE_WARP = 5')
    expect(cs).toContain('PW_RENDERFULLCONTENT')
    expect(cs).toContain('PrintWindow(')
    expect(cs).toContain('CaptureBitmapPrintWindow')
    expect(cs).toContain('biHeight = -captureHeight')
    expect(cs).toContain('if (previousObj == 0 || previousObj == HGDI_ERROR)')
    expect(cs).toContain('fullByteCount > Array.MaxLength')
    expect(cs).toContain('IsWgcSupported()')
    expect(cs).toContain('bgra[i] = 255')
    // Hardware WGC remains the first attempted driver.
    expect(cs.indexOf('D3D_DRIVER_TYPE_HARDWARE')).toBeLessThan(cs.indexOf('D3D_DRIVER_TYPE_WARP'))
    // Bitmap must be deselected from memoryDc before GetDIBits is invoked.
    const deselectIdx = cs.indexOf('SelectObject(memoryDc, previousObj);')
    const getDiBitsIdx = cs.indexOf('GetDIBits(memoryDc, hBitmap')
    expect(deselectIdx).toBeGreaterThan(0)
    expect(getDiBitsIdx).toBeGreaterThan(deselectIdx)
  })
})
