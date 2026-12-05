/**
 * Types for local language-server auto-detection matching `packages/lsp/lsp-stdio`'s `servers` table.
 * @module @hackdevcode/dsh-lsp-detect/types
 */

/**
 * One auto-detected stdio language server in the exact shape `packages/lsp/lsp-stdio` accepts under `servers`.
 */
export interface DetectedLspServerConfig {
  /** Absolute path to the language-server executable (launched without a shell). */
  command: string
  /** Arguments passed to the executable (for example `['--stdio']` or `[]`). */
  args: string[]
  /** Lowercase leading-dot file extension to LSP language id (for example `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Static `initialize` options forwarded to the server; set only when the server needs them. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item; set only when the server needs it. */
  configuration?: unknown
}

/** Record of stable server ids to auto-detected `lsp-stdio` server configurations. */
export type DetectedLanguageServers = Record<string, DetectedLspServerConfig>

/**
 * Options and test seams for {@link detectLanguageServers}.
 * Every filesystem and environment seam defaults to the current Node process.
 */
export interface DetectLanguageServersOptions {
  /**
   * Workspace root directory checked first for local `node_modules/.bin` executables and `node_modules/typescript`.
   * When omitted, only `PATH` directories are searched.
   */
  readonly workspaceRoot?: string
  /**
   * Target platform semantics (`'win32'` uses `;` PATH splitting, `\` joins, and `PATHEXT` resolution;
   * all other values use POSIX `:` splitting and `/` joins). Defaults to `process.platform`.
   */
  readonly platform?: NodeJS.Platform
  /**
   * Search path string formatted for `platform` (`;`-separated on Windows, `:`-separated on POSIX).
   * Defaults to `process.env.PATH` (or `process.env.Path` on Windows).
   */
  readonly pathEnv?: string
  /**
   * Windows executable extension list (for example `'.COM;.EXE;.BAT;.CMD'`).
   * Used only when `platform === 'win32'`; defaults to `process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'`.
   */
  readonly pathExt?: string
  /**
   * File existence predicate for a candidate path; should return `true` only for an existing regular file
   * (or symlink to one), not a directory. Defaults to a synchronous `statSync` regular-file check.
   */
  readonly fileExists?: (filePath: string) => boolean
  /**
   * Optional executability predicate for POSIX files (ignored on `'win32'`, where `PATHEXT` decides).
   * When omitted and a custom `fileExists` is provided, every existing file counts as executable;
   * when both are omitted, the default Node check verifies both regular-file status and `X_OK`.
   */
  readonly isExecutable?: (filePath: string) => boolean
}
