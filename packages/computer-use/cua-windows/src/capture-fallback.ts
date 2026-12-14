/**
 * Ordered Windows screenshot capture strategy and fallback runner: hardware WGC first
 * (default), then WARP software D3D11 WGC, then Win32 `PrintWindow` for RDP sessions and VMs.
 * @module @hackdevcode/dsh-cua-windows/capture-fallback
 */

/** Ordered capture backends supported by `WindowCapture.cs`. */
export const WINDOWS_CAPTURE_METHODS = ['wgc-hardware', 'wgc-warp', 'print-window'] as const

/** One Windows screenshot capture backend. */
export type WindowsCaptureMethod = typeof WINDOWS_CAPTURE_METHODS[number]

/** Result of a capture fallback chain. */
export interface CaptureFallbackOutcome<T> {
  readonly method: WindowsCaptureMethod
  readonly value: T
}

/**
 * Execute capture backends in priority order (`wgc-hardware` -> `wgc-warp` -> `print-window`).
 * Non-fallback errors (`WINDOW_CHANGED` or `CANCELLED` or aborted signal) propagate immediately
 * without trying lower-fidelity fallbacks.
 * @param handlers - capture callbacks keyed by strategy.
 * @param signal - optional cancellation signal.
 * @returns the captured value and the method that succeeded.
 */
export async function runCaptureFallback<T>(
  handlers: Readonly<Record<WindowsCaptureMethod, () => Promise<T>>>,
  signal?: AbortSignal,
): Promise<CaptureFallbackOutcome<T>> {
  let lastError: unknown
  for (const method of WINDOWS_CAPTURE_METHODS) {
    signal?.throwIfAborted()
    try {
      const value = await handlers[method]()
      signal?.throwIfAborted()
      return { method, value }
    } catch (error: unknown) {
      if (signal?.aborted) throw error
      const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined
      if (code === 'WINDOW_CHANGED' || code === 'CANCELLED') throw error
      lastError = error
    }
  }
  throw lastError
}
