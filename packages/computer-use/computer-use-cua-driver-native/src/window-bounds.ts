/**
 * Pure Windows window-rectangle helpers matching `HackDev.Desk`: visible frame selection (`DWMWA_EXTENDED_FRAME_BOUNDS`
 * with `GetWindowRect` fallback), invisible resize-border insets, outer placement math for `SetWindowPos`, and
 * visible-frame crop geometry for `PrintWindow` captures. All coordinates are physical desktop pixels.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/window-bounds
 */

import type { CaptureArea } from './displays.ts'

/** Axis-aligned rectangle in physical desktop pixels (`left`/`top` inclusive, `right`/`bottom` exclusive). */
export interface ScreenRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** Non-negative invisible border widths between a window's raw `GetWindowRect` and its visible extended frame. */
export interface FrameInsets {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** Full `PrintWindow` surface size and visible-frame crop rectangle inside it, in physical pixels. */
export interface CaptureCrop {
  readonly rawWidth: number
  readonly rawHeight: number
  readonly cropX: number
  readonly cropY: number
  readonly width: number
  readonly height: number
}

/**
 * Pick the visible window rectangle: `DWMWA_EXTENDED_FRAME_BOUNDS` when the window is not minimized and DWM returned
 * a non-empty rectangle, falling back to `GetWindowRect` otherwise.
 * @param raw - rectangle reported by `GetWindowRect`.
 * @param extendedFrame - rectangle reported by `DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS)`, if any.
 * @param minimized - whether the window is minimized (`IsIconic`).
 * @returns the rectangle to report and crop to.
 */
export function visibleWindowRect(
  raw: ScreenRect,
  extendedFrame: ScreenRect | undefined,
  minimized: boolean,
): ScreenRect {
  if (
    !minimized
    && extendedFrame !== undefined
    && extendedFrame.right > extendedFrame.left
    && extendedFrame.bottom > extendedFrame.top
  ) {
    return extendedFrame
  }
  return raw
}

/**
 * Measure the non-negative invisible resize-border insets between `GetWindowRect` and the visible extended frame.
 * @param raw - full outer rectangle from `GetWindowRect`.
 * @param visible - visible rectangle from `DWMWA_EXTENDED_FRAME_BOUNDS` (or `raw` on fallback).
 * @returns non-negative per-side border widths in physical pixels.
 */
export function frameInsets(raw: ScreenRect, visible: ScreenRect): FrameInsets {
  return {
    left: Math.max(0, visible.left - raw.left),
    top: Math.max(0, visible.top - raw.top),
    right: Math.max(0, raw.right - visible.right),
    bottom: Math.max(0, raw.bottom - visible.bottom),
  }
}

/**
 * Expand a requested visible window rectangle by its invisible border insets so `SetWindowPos` lands the visible
 * frame exactly at `desired`.
 * @param desired - target visible frame in physical desktop pixels.
 * @param insets - invisible border widths from {@link frameInsets}.
 * @returns outer rectangle to pass to `SetWindowPos`.
 */
export function outerRectForVisiblePlacement(desired: CaptureArea, insets: FrameInsets): CaptureArea {
  return {
    x: desired.x - insets.left,
    y: desired.y - insets.top,
    width: desired.width + insets.left + insets.right,
    height: desired.height + insets.top + insets.bottom,
  }
}

/**
 * Compute the `PrintWindow` surface dimensions and the visible-frame crop rectangle inside that surface, clamped to
 * the raw `GetWindowRect` bounds so cropping never reads outside the bitmap.
 * @param raw - full outer rectangle from `GetWindowRect`.
 * @param visible - visible rectangle from {@link visibleWindowRect}.
 * @returns capture and crop dimensions, or `undefined` when `raw` has zero or negative area.
 */
export function windowCaptureCrop(raw: ScreenRect, visible: ScreenRect): CaptureCrop | undefined {
  const rawWidth = raw.right - raw.left
  const rawHeight = raw.bottom - raw.top
  if (rawWidth <= 0 || rawHeight <= 0) return undefined
  const cropX = Math.max(0, Math.min(rawWidth, visible.left - raw.left))
  const cropY = Math.max(0, Math.min(rawHeight, visible.top - raw.top))
  const width = Math.max(0, Math.min(visible.right - visible.left, rawWidth - cropX))
  const height = Math.max(0, Math.min(visible.bottom - visible.top, rawHeight - cropY))
  if (width <= 0 || height <= 0) {
    return { rawWidth, rawHeight, cropX: 0, cropY: 0, width: rawWidth, height: rawHeight }
  }
  return { rawWidth, rawHeight, cropX, cropY, width, height }
}
