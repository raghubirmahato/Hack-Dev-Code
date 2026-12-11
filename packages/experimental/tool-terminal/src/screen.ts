/**
 * Headless 2D terminal screen emulator and per-session tracker backed by `@xterm/headless` (MIT).
 * @module @hackdevcode/dsh-tool-terminal/screen
 */

import { createRequire } from 'node:module'
import type { Terminal as HeadlessTerminal } from '@xterm/headless'
import { ToolArgsError } from '@hackdevcode/dsh-tools'
import { boundTerminalText } from './render.ts'

/** Default terminal screen width in character columns. */
export const DEFAULT_SCREEN_COLS = 80
/** Default terminal screen height in character rows. */
export const DEFAULT_SCREEN_ROWS = 24
/** Minimum accepted terminal screen width. */
export const MIN_SCREEN_COLS = 2
/** Minimum accepted terminal screen height. */
export const MIN_SCREEN_ROWS = 1
/** Maximum accepted terminal screen width. */
export const MAX_SCREEN_COLS = 500
/** Maximum accepted terminal screen height. */
export const MAX_SCREEN_ROWS = 200

/** Zero-based cursor coordinates inside the active viewport. */
export interface TerminalCursor {
  /** Zero-based viewport row (`0` to `rows - 1`). */
  readonly row: number
  /** Zero-based viewport column (`0` to `cols`). */
  readonly col: number
}

/** Immutable 2D snapshot of the active terminal cell grid and cursor. */
export interface TerminalScreenSnapshot {
  /** Viewport width in columns. */
  readonly cols: number
  /** Viewport height in rows. */
  readonly rows: number
  /** Current zero-based cursor location in the viewport. */
  readonly cursor: TerminalCursor
  /** Whether the terminal is currently displaying the alternate screen buffer. */
  readonly altScreen: boolean
  /** Viewport rows in screen order (`lines.length === rows`), trailing spaces trimmed per row. */
  readonly lines: string[]
}

/** Configuration for a headless {@link TerminalScreen}. */
export interface TerminalScreenOptions {
  /** Viewport width in columns (default 80). */
  cols?: number
  /** Viewport height in rows (default 24). */
  rows?: number
  /** Retained normal-buffer scrollback lines (default 1000). */
  scrollback?: number
}

const requireFromHere = createRequire(import.meta.url)
let cachedHeadless: typeof import('@xterm/headless') | undefined

function loadHeadless(): typeof import('@xterm/headless') {
  cachedHeadless ??= requireFromHere('@xterm/headless') as typeof import('@xterm/headless')
  return cachedHeadless
}

/**
 * Validate optional terminal screen dimensions and return resolved positive integer dimensions.
 * @param cols - optional column count.
 * @param rows - optional row count.
 * @returns validated `{ cols, rows }` pair using defaults when omitted.
 */
export function resolveScreenDimensions(cols?: number, rows?: number): { cols: number; rows: number } {
  const resolvedCols = cols ?? DEFAULT_SCREEN_COLS
  const resolvedRows = rows ?? DEFAULT_SCREEN_ROWS
  const violations: string[] = []
  if (!Number.isSafeInteger(resolvedCols) || resolvedCols < MIN_SCREEN_COLS || resolvedCols > MAX_SCREEN_COLS) {
    violations.push(`cols must be an integer between ${MIN_SCREEN_COLS} and ${MAX_SCREEN_COLS}`)
  }
  if (!Number.isSafeInteger(resolvedRows) || resolvedRows < MIN_SCREEN_ROWS || resolvedRows > MAX_SCREEN_ROWS) {
    violations.push(`rows must be an integer between ${MIN_SCREEN_ROWS} and ${MAX_SCREEN_ROWS}`)
  }
  if (violations.length > 0) throw new ToolArgsError(violations)
  return { cols: resolvedCols, rows: resolvedRows }
}

/**
 * Headless 2D cell-grid terminal screen wrapper over `@xterm/headless`.
 */
export class TerminalScreen {
  private readonly terminal: HeadlessTerminal
  private pending: Promise<void> = Promise.resolve()
  private activeWriteResolve: (() => void) | undefined
  private lastCols: number
  private lastRows: number
  private disposed = false

  /**
   * Create a new headless 2D screen with the requested viewport dimensions.
   * @param options - optional columns, rows, and scrollback limit.
   */
  constructor(options: TerminalScreenOptions = {}) {
    const { cols, rows } = resolveScreenDimensions(options.cols, options.rows)
    this.lastCols = cols
    this.lastRows = rows
    const { Terminal } = loadHeadless()
    this.terminal = new Terminal({
      cols,
      rows,
      scrollback: options.scrollback ?? 1000,
      allowProposedApi: true,
      convertEol: true,
    })
  }

  /**
   * Current viewport width in columns.
   * @returns column count.
   */
  get cols(): number {
    return this.terminal.cols
  }

  /**
   * Current viewport height in rows.
   * @returns row count.
   */
  get rows(): number {
    return this.terminal.rows
  }

  /**
   * Feed raw terminal output bytes or text into the emulator and wait until parsed.
   * @param data - raw PTY output string or UTF-8 byte array.
   * @returns promise that resolves once the chunk has been applied to the cell grid.
   */
  write(data: string | Uint8Array): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (typeof data === 'string' && data.length === 0) return Promise.resolve()
    if (data instanceof Uint8Array && data.byteLength === 0) return Promise.resolve()
    const next = this.pending.then(() => new Promise<void>((resolve) => {
      if (this.disposed) {
        resolve()
        return
      }
      const finish = (): void => {
        if (this.activeWriteResolve === finish) this.activeWriteResolve = undefined
        resolve()
      }
      this.activeWriteResolve = finish
      this.terminal.write(data, finish)
    }))
    this.pending = next
    return next
  }

  /**
   * Wait for every queued write on this screen to finish parsing.
   * @returns promise that resolves when no writes remain pending.
   */
  async flush(): Promise<void> {
    while (true) {
      const current = this.pending
      await current
      if (this.pending === current) return
    }
  }

  /**
   * Resize the virtual terminal viewport.
   * @param cols - new width in columns.
   * @param rows - new height in rows.
   */
  resize(cols: number, rows: number): void {
    if (this.disposed) return
    const dimensions = resolveScreenDimensions(cols, rows)
    this.lastCols = dimensions.cols
    this.lastRows = dimensions.rows
    this.terminal.resize(dimensions.cols, dimensions.rows)
  }

  /**
   * Capture an immutable snapshot of the active viewport cell grid and cursor position.
   * @returns current 2D screen dimensions, cursor coordinates, buffer mode, and trimmed rows.
   */
  snapshot(): TerminalScreenSnapshot {
    if (this.disposed) {
      return {
        cols: this.lastCols,
        rows: this.lastRows,
        cursor: { row: 0, col: 0 },
        altScreen: false,
        lines: Array.from({ length: this.lastRows }, () => ''),
      }
    }
    const active = this.terminal.buffer.active
    const rows = this.terminal.rows
    const cols = this.terminal.cols
    const lines: string[] = []
    for (let row = 0; row < rows; row++) {
      const line = active.getLine(active.baseY + row)
      lines.push(line === undefined ? '' : line.translateToString(true))
    }
    return {
      cols,
      rows,
      cursor: {
        row: Math.max(0, Math.min(rows - 1, active.cursorY)),
        col: Math.max(0, Math.min(cols, active.cursorX)),
      },
      altScreen: active.type === 'alternate',
      lines,
    }
  }

  /**
   * Dispose the underlying headless terminal emulator idempotently and settle any in-flight write.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const resolveActive = this.activeWriteResolve
    this.activeWriteResolve = undefined
    this.terminal.dispose()
    resolveActive?.()
  }
}

/**
 * Per-session registry of headless 2D screens so raw output streams and tool calls share one view.
 */
export class TerminalScreenTracker {
  private readonly screens = new Map<string, TerminalScreen>()

  /**
   * Create and register a screen for one terminal session, replacing any previous instance for that id.
   * @param sessionId - terminal session identifier.
   * @param options - optional screen dimensions and scrollback configuration.
   * @returns newly registered screen instance.
   */
  open(sessionId: string, options: TerminalScreenOptions = {}): TerminalScreen {
    const existing = this.screens.get(sessionId)
    if (existing !== undefined) existing.dispose()
    const screen = new TerminalScreen(options)
    this.screens.set(sessionId, screen)
    return screen
  }

  /**
   * Retrieve the tracked screen for one session when present.
   * @param sessionId - terminal session identifier.
   * @returns tracked screen or undefined.
   */
  get(sessionId: string): TerminalScreen | undefined {
    return this.screens.get(sessionId)
  }

  /**
   * Feed raw output into a session's 2D screen, lazily initializing default dimensions when absent.
   * @param sessionId - terminal session identifier.
   * @param data - raw terminal output chunk.
   * @returns promise that resolves once the chunk is parsed.
   */
  feed(sessionId: string, data: string | Uint8Array): Promise<void> {
    const screen = this.screens.get(sessionId) ?? this.open(sessionId)
    return screen.write(data)
  }

  /**
   * Wait for pending writes and capture the session's current 2D screen snapshot.
   * @param sessionId - terminal session identifier.
   * @returns current snapshot, or undefined when the session is not tracked.
   */
  async snapshot(sessionId: string): Promise<TerminalScreenSnapshot | undefined> {
    const screen = this.screens.get(sessionId)
    if (screen === undefined) return undefined
    await screen.flush()
    return screen.snapshot()
  }

  /**
   * Dispose and remove the tracked screen for one session.
   * @param sessionId - terminal session identifier.
   */
  close(sessionId: string): void {
    const screen = this.screens.get(sessionId)
    if (screen === undefined) return
    this.screens.delete(sessionId)
    screen.dispose()
  }

  /**
   * Dispose and remove every tracked session screen.
   */
  disposeAll(): void {
    for (const screen of this.screens.values()) {
      screen.dispose()
    }
    this.screens.clear()
  }
}

/**
 * Render one 2D terminal screen snapshot with its dimension and cursor header.
 * @param snapshot - captured 2D cell grid and cursor state.
 * @param maxBytes - optional UTF-8 byte cap for the formatted result.
 * @returns formatted header line followed by the 2D screen lines.
 */
export function renderScreen(snapshot: TerminalScreenSnapshot, maxBytes?: number): string {
  const altSuffix = snapshot.altScreen ? ' [alt]' : ''
  const header = `[screen: ${snapshot.cols}x${snapshot.rows} cursor=(${snapshot.cursor.row},${snapshot.cursor.col})]${altSuffix}`
  const rendered = `${header}\n${snapshot.lines.join('\n')}`
  return maxBytes === undefined ? rendered : boundTerminalText(rendered, maxBytes)
}
