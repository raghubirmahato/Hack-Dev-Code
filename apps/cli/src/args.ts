/**
 * Parses launcher flags only up to the first unrecognized token. Forward the remainder verbatim so the
 * selected app owns its flags, help text and parse errors.
 * @see [App arguments](../README.md#app-arguments)
 * @module @hackdevcode/dsh/args
 */

import { Command, CommanderError, InvalidArgumentError } from 'commander'

/** Boot a named profile and hand it the invocation's inner arguments. */
interface ProfileInvocation {
  mode: 'profile'
  profile: string
  /** Shipped template that replaces the named profile. */
  fromDefaultProfile?: string | undefined
  /** Extra patch-list overlays applied after the profile's own layer, in argv order. */
  patches: string[]
  /** Everything after the launcher's own flags, verbatim, for injected app plugins. */
  args: string[]
}

/** Print a composed profile tree and exit without booting. */
interface DumpConfigInvocation {
  mode: 'dump-config'
  profile: string
  /** Shipped template that replaces the named profile. */
  fromDefaultProfile?: string | undefined
  /** Omit the profile's user layer and --patch overlays; print bundle layers only. */
  defaultOnly: boolean
  patches: string[]
}

/** Print declared plugin schemas without mounting the profile. */
interface DumpConfigSchemaInvocation {
  mode: 'dump-config-schema'
  profile: string
  /** Shipped template that replaces the named profile. */
  fromDefaultProfile?: string | undefined
  patches: string[]
}

/** Manage a profile's plugins: forward `args` to pnpm inside the profile directory. */
interface PluginInvocation {
  mode: 'plugin'
  profile: string
  /** Raw pnpm arguments, verbatim. */
  args: string[]
}

/** `hackdev sessions store [jsonl|sqlite]`: print or switch the home's Session store. */
interface SessionsStoreInvocation {
  mode: 'sessions'
  action: 'store'
  /** The store to switch to; absent prints the current one. */
  store?: 'jsonl' | 'sqlite'
}

/** `hackdev sessions export-jsonl <dir>`: copy every SQLite Session to JSONL in a new folder. */
interface SessionsExportInvocation {
  mode: 'sessions'
  action: 'export-jsonl'
  /** The new or empty target folder, as given. */
  target: string
}

/** A `hackdev sessions` command. */
export type SessionsInvocation = SessionsStoreInvocation | SessionsExportInvocation

/** `hackdev daemon <action>`: run the Web Host in the background for this user. */
export interface DaemonInvocation {
  mode: 'daemon'
  action: 'install' | 'uninstall' | 'start' | 'stop' | 'status' | 'url'
  /** `install --preset <name>`: permission preset for the runs the daemon starts; `unattended-safe` when absent. */
  preset?: string
}

/** `hackdev audit verify [--file <path>]`: verify the hash-chained JSONL audit log. */
export interface AuditInvocation {
  mode: 'audit'
  action: 'verify'
  /** Optional explicit audit JSONL path; defaults to `<DSH_HOME>/audit/audit.jsonl`. */
  file?: string
}

/**
 * {@link parseDshArgs} has already printed help, the version, or usage
 * diagnostics. The caller sets `process.exitCode` and returns so Node drains
 * V8 background tasks instead of blocking in `process.exit`.
 */
interface ExitInvocation {
  mode: 'exit'
  exitCode: number
}

/** The resolved `dsh` invocation. */
export type DshInvocation =
  | ProfileInvocation | DumpConfigInvocation | DumpConfigSchemaInvocation | PluginInvocation | SessionsInvocation | DaemonInvocation
  | AuditInvocation | ExitInvocation

/** Launcher flags for profile boot and configuration dumps. */
interface BootOptions {
  patch?: string[]
  dumpConfig?: boolean
  dumpDefaultConfig?: boolean
  dumpConfigSchema?: boolean
  fromDefaultProfile?: string
}

/**
 * Repeatable single-value collector: `--patch a.yml --patch b.yml`. Never
 * variadic — a variadic `--patch` would swallow the inner arguments.
 */
const collect = (value: string, previous: string[] = []): string[] => [...previous, value]

function selectProfile(value: string, previous?: string): string {
  if (previous !== undefined) throw new InvalidArgumentError('select a profile only once')
  return value
}

function rejectElectronProfile(program: Command, profile: string): void {
  if (profile.toLowerCase() === 'desktop') {
    program.error('error: profile "desktop" is managed exclusively by the Electron application')
  }
}

/** The launcher's own help text; each app prints its own. */
const HELP_EXAMPLES = `
Examples:
  hackdev web                                   boot the web profile (same as: hackdev --profile web)
  hackdev rescue --from-default-profile web
                                            recreate rescue from the shipped web template, then boot it
  hackdev headless "run the tests"              answer one task, print the result, and exit
  hackdev tui --patch ./extra.yml               boot a custom profile with one extra overlay
  hackdev tui --resume <session>                arguments after the launcher flags reach the app
  hackdev web --help                            the web app's own flags and help
  hackdev plugin --profile tui add <package>    install a plugin into the tui profile
  hackdev sessions store sqlite                 keep this home's Sessions in SQLite (backs up first)
`

/**
 * Resolve a boot or dump invocation from the launcher flags and the leftover
 * inner arguments.
 * @param program - the command whose options were parsed.
 * @param profile - the profile these flags boot.
 * @param options - the launcher flags commander collected.
 * @param args - the leftover arguments, in argv order.
 * @returns the resolved invocation.
 */
function resolveBoot(program: Command, profile: string, options: BootOptions, args: string[]): DshInvocation {
  const patches = options.patch ?? []
  if (patches.includes('')) program.error('error: --patch needs a path')
  if (options.fromDefaultProfile === '') program.error('error: --from-default-profile needs a name')
  const dumps = [options.dumpConfig, options.dumpDefaultConfig, options.dumpConfigSchema].filter(Boolean)
  if (dumps.length === 0) {
    return { mode: 'profile', profile, fromDefaultProfile: options.fromDefaultProfile, patches, args }
  }
  if (dumps.length > 1) {
    program.error('error: --dump-config, --dump-default-config, and --dump-config-schema are mutually exclusive')
  }
  // The dump is boot-free: it never runs app command-line providers, so it
  // cannot show what those flags would decide, and printing a tree that differs
  // from the same invocation's boot would mislead.
  if (args.length > 0) {
    program.error(`error: config dumps take no app arguments, got ${args.map(argument => JSON.stringify(argument)).join(' ')}`)
  }
  if (options.dumpConfigSchema === true) {
    return { mode: 'dump-config-schema', profile, fromDefaultProfile: options.fromDefaultProfile, patches }
  }
  const defaultOnly = options.dumpDefaultConfig === true
  if (defaultOnly && patches.length > 0) {
    program.error('error: --dump-default-config prints the bundle layers and takes no --patch')
  }
  return { mode: 'dump-config', profile, fromDefaultProfile: options.fromDefaultProfile, defaultOnly, patches }
}

/**
 * Resolve argv into one invocation; help, version, and usage errors are printed
 * before returning an `exit` invocation with the intended status code.
 * @param argv - arguments after the Node binary and script.
 * @param version - version string printed by `--version`.
 * @param manageDesktopProfile - permit Desktop's installed carrier to manage its reserved profile's plugins.
 * @returns the resolved invocation.
 */
export function parseDshArgs(argv: readonly string[], version: string, manageDesktopProfile = false): DshInvocation {
  const first = argv[0]
  let resolved: DshInvocation | undefined
  // Annotated, not inferred: the actions below call back into `program`, and an
  // inferred type would be circular through its own chain.
  const program: Command = new Command()
  program
    .name('hackdev')
    .version(version, '-V, --version', 'output the version number')
    .usage('[--profile] <name> [options] [app-args...]\n       hackdev plugin --profile <name> <pnpm-args...>')
    .description('hackdev: boot a Hack Dev Code profile — an ordered stack of plugin-bundle patch layers under your own overrides.')
    .addHelpText('after', HELP_EXAMPLES)
    .exitOverride()
    // The launcher's flags come first and end at the first token it does not
    // know; everything from there on belongs to the booted app, including
    // its -h. `hackdev -h` with no profile still prints this help, below.
    .helpOption(false)
    .helpCommand(false)
    .allowUnknownOption()
    .passThroughOptions()
    .enablePositionalOptions()
    .argument('[args...]', 'arguments for the booted profile\'s app (see: hackdev --profile <name> --help)')
    .option('--profile <name>', 'the profile under $DSH_HOME/profiles to boot', selectProfile)
    .option('--from-default-profile <name>', 'replace a custom profile with a fresh copy of a shipped profile template')
    .option('--patch <path>', 'extra patch-list overlay applied after the profile layer (repeatable)', collect)
    .option('--dump-config', 'print the composed profile tree and exit')
    .option('--dump-config-schema', 'print JSON Schema for profile entries and patches without mounting')
    .option('--dump-default-config', 'print the profile tree without its user layer or --patch overlays and exit')
    .action((args: string[], options: BootOptions & { profile?: string }) => {
      // With the app owning -h, the launcher's own help is what a bare
      // `hackdev -h` (no profile to hand it to) must print.
      if (options.profile === undefined) {
        if (args.some(argument => argument === '-h' || argument === '--help')) program.help()
        program.error('error: --profile <name> is required')
      }
      const profile = options.profile
      if (profile === '') program.error('error: --profile needs a name')
      rejectElectronProfile(program, profile)
      resolved = resolveBoot(program, profile, options, args)
    })

  if (first === 'plugin') {
    const plugin = program.command('plugin').description('manage a profile\'s plugins by forwarding the remaining arguments to pnpm in the profile directory')
    plugin
      // Commander copies the launcher's disabled help option into subcommands. The
      // forwarder restores its own help and stops reading options at forwarded pnpm input.
      .helpOption('-h, --help', 'show this help')
      .passThroughOptions()
      .requiredOption('--profile <name>', 'the profile whose plugins to manage (initialized on first use)', selectProfile)
      .allowUnknownOption()
      .argument('[args...]', 'pnpm arguments, forwarded verbatim (add <pkg>, remove <pkg>, why <pkg>, ...)')
      .action((args: string[], options: { profile: string }) => {
        if (options.profile === '') program.error('error: --profile needs a name')
        if (!manageDesktopProfile) rejectElectronProfile(plugin, options.profile)
        if (args.length === 0) program.error('error: plugin needs pnpm arguments to forward (e.g. add <package>)')
        resolved = { mode: 'plugin', profile: options.profile.toLowerCase() === 'desktop' ? 'desktop' : options.profile, args }
      })
  }

  if (first === 'sessions') {
    const sessions = program.command('sessions')
      .description('choose where this home keeps its Sessions (JSONL files or a SQLite database) and move between them')
      .helpOption('-h, --help', 'show this help')
      .addHelpText('after', '\nClose every Hack Dev Code window and process on this home before switching: a running one keeps its old store.')
    sessions.command('store')
      .description('print the Session store, or switch to another one (switching backs the Sessions up first)')
      .helpOption('-h, --help', 'show this help')
      .argument('[store]', 'jsonl or sqlite; omit to print the current store')
      .action((store?: string) => {
        if (store !== undefined && store !== 'jsonl' && store !== 'sqlite') sessions.error(`error: unknown store "${store}"; use jsonl or sqlite`)
        resolved = { mode: 'sessions', action: 'store', ...store === undefined ? {} : { store: store as 'jsonl' | 'sqlite' } }
      })
    sessions.command('export-jsonl')
      .description('copy every Session in the SQLite store to JSONL logs in a new folder, leaving the store as it is')
      .helpOption('-h, --help', 'show this help')
      .argument('<dir>', 'a new or empty folder for the copy')
      .action((target: string) => {
        resolved = { mode: 'sessions', action: 'export-jsonl', target }
      })
  }

  if (first === 'daemon') {
    const daemon = program.command('daemon')
      .description('run the Web Host in the background for this user, so closing the window keeps runs going')
      .helpOption('-h, --help', 'show this help')
    daemon.command('install')
      .description('start the Web Host now and whenever you log in, restarting it after a crash '
        + '(a per-user login entry on Windows, a LaunchAgent on macOS, systemd --user on Linux)')
      .option('--preset <name>', 'permission preset for runs the daemon starts (default: unattended-safe)')
      .helpOption('-h, --help', 'show this help')
      .action((options: { preset?: string }) => {
        const preset = options.preset?.trim()
        if (options.preset !== undefined && preset === '') program.error('error: --preset requires a non-empty preset name')
        resolved = { mode: 'daemon', action: 'install', ...preset === undefined ? {} : { preset } }
      })
    for (const [action, description] of [
      ['uninstall', 'stop it and remove the login start'],
      ['start', 'start the installed Web Host'],
      ['stop', 'stop the installed Web Host'],
      ['status', 'print whether the installed Web Host runs'],
      ['url', 'print the sign-in address of the running Web Host'],
    ] as const) {
      daemon.command(action).description(description).helpOption('-h, --help', 'show this help')
        .action(() => { resolved = { mode: 'daemon', action } })
    }
  }

  if (first === 'audit') {
    const audit = program.command('audit')
      .description('inspect and verify the hash-chained audit log')
      .helpOption('-h, --help', 'show this help')
    audit.command('verify')
      .description('verify the hash-chained JSONL audit log and report the first broken row')
      .helpOption('-h, --help', 'show this help')
      .option('--file <path>', 'path to the audit JSONL file (defaults to <DSH_HOME>/audit/audit.jsonl)')
      .action((options: { file?: string }) => {
        if (options.file === '') audit.error('error: --file needs a path')
        resolved = { mode: 'audit', action: 'verify', ...options.file === undefined ? {} : { file: options.file } }
      })
  }

  try {
    const expanded = first !== undefined && !first.startsWith('-')
      && first !== 'plugin' && first !== 'sessions' && first !== 'daemon' && first !== 'audit'
      ? ['--profile', ...argv]
      : argv
    program.parse(expanded, { from: 'user' })
  } catch (error) {
    // `.exitOverride()` throws `CommanderError` after writing `--version`, `--help`,
    // or usage diagnostics. Returning lets Node service foreground V8 GC requests
    // from background compiler threads instead of deadlocking in `process.exit`.
    /* v8 ignore next -- exitOverride turns every Commander exit into CommanderError */
    if (!(error instanceof CommanderError)) throw error
    return { mode: 'exit', exitCode: error.exitCode }
  }
  /* v8 ignore next -- an action resolves or Commander throws */
  if (resolved === undefined) throw new Error('dsh: no invocation resolved')
  return resolved
}
