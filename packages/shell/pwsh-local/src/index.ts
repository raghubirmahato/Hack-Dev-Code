/**
 * Launches noninteractive PowerShell through ctx.subprocess. Pass the entire command as one argument to
 * -Command so PowerShell alone parses quoting and Windows paths.
 * @see [Running commands](../README.md#running-commands)
 * @module @hackdevcode/dsh-pwsh-local
 */

import type { Context, Volatile } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { LocalShellConfigFields, LocalShellExecutor } from '@hackdevcode/dsh-shell-local'
import type { LocalShellConfig } from '@hackdevcode/dsh-shell-local'
import type { ShellExecSpec, ShellProgram } from '@hackdevcode/dsh-shell'
import { resolvePwshPath } from './resolve.ts'

/**
 * Model-friendly environment overrides for PowerShell: disable colors and
 * pagers that would garble tool output. `TERM=dumb` is a POSIX concept and is
 * deliberately absent; `NO_COLOR` is honored by modern pwsh renderers.
 * Python writes to a pipe in the Windows code page and fails on Nepali, Hindi
 * or even a tick mark; the collector reads UTF-8, so that is what it gets.
 */
export const ENV_OVERRIDES = {
  NO_COLOR: '1',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  PYTHONIOENCODING: 'utf-8',
} as const

/**
 * UTF-8 output pinning prepended to every command. The subprocess collector
 * decodes output bytes as UTF-8, but Windows PowerShell 5.1 (the last-resort
 * executable fallback) writes the console/OEM code page by default, which
 * garbles non-ASCII output; pwsh 7 defaults to UTF-8 and is unaffected. The
 * statements ride on line 1 after `; ` separators so PowerShell error line
 * numbers stay accurate.
 */
export const ENCODING_PREAMBLE =
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); '

/**
 * Makes `>` and Out-File write UTF-8 in Windows PowerShell 5.1, whose default is UTF-16; it adds a byte order mark.
 * PowerShell 7 already writes UTF-8 without one.
 */
const WINDOWS_POWERSHELL_PREAMBLE = "$PSDefaultParameterValues['Out-File:Encoding']='utf8'; "

/** Validated plugin configuration with live command budgets. */
export interface Config extends LocalShellConfig {
  /**
   * Explicit pwsh executable. When omitted, well-known Windows install
   * locations and PATH entries are probed in order (PowerShell 7 install,
   * PATH entries such as the Microsoft Store install, then Windows
   * PowerShell 5.1), falling back to a bare `pwsh` resolved through PATH.
   */
  pwshPath: Volatile<string | undefined>
}

// Resolution lives in its own dependency-free module so the repository's
// coverage-gate probe shares the exact definition the suites use.
export { candidatePwshPaths, resolvePwshPath } from './resolve.ts'

/**
 * Local PowerShell executor over `ctx.subprocess`. Bounded output, spill
 * files, and managed-range termination are the subprocess service's mechanics;
 * this executor supplies their configured budgets per spawn.
 */
export class PwshLocalExecutor extends LocalShellExecutor<Config> {
  static override inject = ['subprocess']

  static Config = z.object({
    ...LocalShellConfigFields,
    pwshPath: z.string().volatile(),
  })

  /** The declared executable the current {@link pwshPath} was resolved from. */
  private declaredPwshPath: string | undefined

  /** The pwsh executable resolved from the current config. */
  private resolvedPwshPath: string

  /** The pwsh executable every command runs through; a changed declared path is probed again on the next read. */
  get pwshPath(): string {
    const declared = this.config.pwshPath.get()
    if (declared !== this.declaredPwshPath) {
      this.resolvedPwshPath = resolvePwshPath(declared)
      this.declaredPwshPath = declared
    }
    return this.resolvedPwshPath
  }

  constructor(ctx: Context, config: Config) {
    super(ctx, config, 'pwsh-local', ENV_OVERRIDES)
    this.declaredPwshPath = config.pwshPath.get()
    this.resolvedPwshPath = resolvePwshPath(this.declaredPwshPath)
  }

  /** Commands run through the configured or resolved PowerShell executable. */
  override get program(): ShellProgram {
    return { dialect: 'pwsh', executable: this.pwshPath }
  }

  /** Confinement wraps the same UTF-8 preamble and command as direct execution. */
  protected override argv(spec: ShellExecSpec): string[] {
    const { executable } = this.program
    const files = /(?:^|[\\/])powershell(?:\.exe)?$/iu.test(executable) ? WINDOWS_POWERSHELL_PREAMBLE : ''
    return [executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${ENCODING_PREAMBLE}${files}${spec.command}`]
  }
}

export default PwshLocalExecutor
