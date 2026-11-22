import { describe, expect, it } from 'vitest'
import { DESK_CSHARP, ocrScript, windowCapture, windowsBackend } from '../src/displays.ts'
import type { WindowInfo } from '../src/displays.ts'
import {
  frameInsets,
  outerRectForVisiblePlacement,
  visibleWindowRect,
  windowCaptureCrop,
} from '../src/window-bounds.ts'
import type { ScreenRect } from '../src/window-bounds.ts'

describe('Windows DWM visible window bounds', () => {
  it('uses DWMWA_EXTENDED_FRAME_BOUNDS for normal windows and falls back to GetWindowRect when minimized or unavailable', () => {
    const raw: ScreenRect = { left: 93, top: 100, right: 907, bottom: 707 }
    const extended: ScreenRect = { left: 100, top: 100, right: 900, bottom: 700 }

    expect(visibleWindowRect(raw, extended, false)).toEqual(extended)
    expect(visibleWindowRect(raw, undefined, false)).toEqual(raw)
    expect(visibleWindowRect(raw, { left: 0, top: 0, right: 0, bottom: 0 }, false)).toEqual(raw)
    expect(visibleWindowRect(raw, { left: 200, top: 100, right: 100, bottom: 300 }, false)).toEqual(raw)
    expect(visibleWindowRect({ left: -32000, top: -32000, right: -31840, bottom: -31972 }, extended, true)).toEqual({
      left: -32000, top: -32000, right: -31840, bottom: -31972,
    })
  })

  it('measures non-negative invisible resize-border insets across DPI scales and borderless windows', () => {
    // 100% DPI: ~7 px invisible border on left, right, and bottom.
    expect(frameInsets(
      { left: 93, top: 100, right: 907, bottom: 707 },
      { left: 100, top: 100, right: 900, bottom: 700 },
    )).toEqual({ left: 7, top: 0, right: 7, bottom: 7 })

    // 150% DPI: ~11 px invisible border in physical pixels.
    expect(frameInsets(
      { left: -11, top: 0, right: 1451, bottom: 911 },
      { left: 0, top: 0, right: 1440, bottom: 900 },
    )).toEqual({ left: 11, top: 0, right: 11, bottom: 11 })

    // Borderless window or GetWindowRect fallback.
    expect(frameInsets(
      { left: 0, top: 0, right: 1920, bottom: 1080 },
      { left: 0, top: 0, right: 1920, bottom: 1080 },
    )).toEqual({ left: 0, top: 0, right: 0, bottom: 0 })

    // Anomalous extended rect outside raw rect clamps safely to zero rather than producing negative borders.
    expect(frameInsets(
      { left: 100, top: 100, right: 500, bottom: 400 },
      { left: 95, top: 98, right: 505, bottom: 404 },
    )).toEqual({ left: 0, top: 0, right: 0, bottom: 0 })
  })

  it('adds invisible border insets back for SetWindowPos so the visible frame lands where asked', () => {
    const insets = { left: 7, top: 0, right: 7, bottom: 7 }
    // Side-by-side tiling on a 1920x1080 display leaves no gap between the two visible frames.
    const leftPane = outerRectForVisiblePlacement({ x: 0, y: 0, width: 960, height: 1080 }, insets)
    const rightPane = outerRectForVisiblePlacement({ x: 960, y: 0, width: 960, height: 1080 }, insets)
    expect(leftPane).toEqual({ x: -7, y: 0, width: 974, height: 1087 })
    expect(rightPane).toEqual({ x: 953, y: 0, width: 974, height: 1087 })

    // Round-trip: removing the insets from the placed outer rect recovers the exact visible frame.
    const placedRaw: ScreenRect = {
      left: leftPane.x,
      top: leftPane.y,
      right: leftPane.x + leftPane.width,
      bottom: leftPane.y + leftPane.height,
    }
    const resultingVisible: ScreenRect = {
      left: placedRaw.left + insets.left,
      top: placedRaw.top + insets.top,
      right: placedRaw.right - insets.right,
      bottom: placedRaw.bottom - insets.bottom,
    }
    expect(resultingVisible).toEqual({ left: 0, top: 0, right: 960, bottom: 1080 })

    // Works on a secondary monitor with negative physical coordinates and 150% DPI insets.
    expect(outerRectForVisiblePlacement(
      { x: -1920, y: 120, width: 1000, height: 700 },
      { left: 11, top: 0, right: 11, bottom: 11 },
    )).toEqual({ x: -1931, y: 120, width: 1022, height: 711 })
  })

  it('crops PrintWindow surfaces to the visible frame so captures have no transparent border margin', () => {
    // Standard Windows 10/11 window: 814x607 raw surface cropped to 800x600 starting at (7, 0).
    expect(windowCaptureCrop(
      { left: 93, top: 100, right: 907, bottom: 707 },
      { left: 100, top: 100, right: 900, bottom: 700 },
    )).toEqual({ rawWidth: 814, rawHeight: 607, cropX: 7, cropY: 0, width: 800, height: 600 })

    // Borderless / fallback window: zero crop offset, full surface kept.
    expect(windowCaptureCrop(
      { left: 0, top: 0, right: 800, bottom: 600 },
      { left: 0, top: 0, right: 800, bottom: 600 },
    )).toEqual({ rawWidth: 800, rawHeight: 600, cropX: 0, cropY: 0, width: 800, height: 600 })

    // Clamps visible frame safely within raw bounds and handles degenerate rects without out-of-bounds crops.
    expect(windowCaptureCrop(
      { left: 100, top: 100, right: 500, bottom: 400 },
      { left: 90, top: 90, right: 520, bottom: 420 },
    )).toEqual({ rawWidth: 400, rawHeight: 300, cropX: 0, cropY: 0, width: 400, height: 300 })

    expect(windowCaptureCrop(
      { left: 100, top: 100, right: 500, bottom: 400 },
      { left: 600, top: 600, right: 800, bottom: 800 },
    )).toEqual({ rawWidth: 400, rawHeight: 300, cropX: 0, cropY: 0, width: 400, height: 300 })

    expect(windowCaptureCrop(
      { left: 100, top: 100, right: 100, bottom: 400 },
      { left: 100, top: 100, right: 100, bottom: 400 },
    )).toBeUndefined()
  })

  it('generates PrintWindow capture and OCR scripts that crop to CaptureBounds and uses DWM in DESK_CSHARP', async () => {
    expect(DESK_CSHARP).toContain('DwmGetWindowAttribute(IntPtr h, int attribute, out RECT value, int size)')
    expect(DESK_CSHARP).toContain('DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT)))')
    expect(DESK_CSHARP).toContain('FrameInsets(h, out left, out top, out right, out bottom)')
    expect(DESK_CSHARP).toContain('SetWindowPos(h, IntPtr.Zero, x - left, y - top, width + left + right, height + top + bottom, 0x0014)')

    const fragment = windowCapture(42)
    expect(fragment).toContain('[HackDev.Desk]::CaptureBounds(42)')
    expect(fragment).toContain('[HackDev.Desk]::PrintTo(42, $hdc)')
    expect(fragment).toContain('$full.Clone((New-Object System.Drawing.Rectangle($cb[2], $cb[3], $cb[4], $cb[5]))')
    expect(fragment).toContain('$bw = $bmp.Width; $bh = $bmp.Height;')

    const ocr = ocrScript({ x: 100, y: 100, width: 800, height: 600 }, 42)
    expect(ocr).toContain('$bx = 100; $by = 100; $bw = 800; $bh = 600;')
    expect(ocr).toContain('[HackDev.Desk]::CaptureBounds(42)')

    const scripts: string[] = []
    const win: WindowInfo = {
      handle: 42, pid: 7, process: 'notepad', title: 'Untitled',
      x: 100, y: 100, width: 800, height: 600, minimized: false, foreground: false,
    }
    const backend = windowsBackend(async (script) => {
      scripts.push(script)
      return scripts.length === 1 ? '800 600 1' : 'BLANK'
    })
    expect(await backend.captureWindow?.('C:\\tmp\\win.png', win, 1280)).toEqual({ width: 800, height: 600, scale: 1 })
    expect(await backend.captureWindow?.('C:\\tmp\\win.png', win, 1280)).toBeUndefined()
    expect(scripts[0]).toContain('[HackDev.Desk]::CaptureBounds(42)')
  })

  it.runIf(process.platform === 'win32')('compiles HackDev.Desk with DWM bounds helpers in Windows PowerShell', async () => {
    const backend = windowsBackend()
    try {
      const displays = await backend.list()
      expect(displays.length).toBeGreaterThan(0)
      const windows = await backend.windows()
      expect(Array.isArray(windows)).toBe(true)
    } finally {
      backend.close()
    }
  }, 30_000)
})
