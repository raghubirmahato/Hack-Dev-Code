/**
 * Hack Dev Code mission tools. `hackdev` runs a fixed multi-agent pipeline
 * (planning council that sizes a specialist team, waves of parallel builders
 * with a shared blackboard, fact-check, verifier, quality/UX and security gates,
 * and an integrator that turns unmet acceptance criteria into the next wave)
 * over the workflow and subagent seams; `hackdev_swarm` runs a coordinator, named
 * workers and adversarial verifiers that coordinate on one shared message board;
 * `hackdev_review` runs only the gates on the current workspace.
 * @module @hackdevcode/dsh-tool-hackdev
 */

import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { JsonValue } from '@hackdevcode/dsh-util-values'
import type { SubagentProvider } from '@hackdevcode/dsh-subagent'
import { delegationDepthOf, STRUCTURED_OUTPUT_TOOL } from '@hackdevcode/dsh-subagent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@hackdevcode/dsh-tools'
import type { ToolCallView, ToolResultView } from '@hackdevcode/dsh-tools'
import { AgentToolRegistry } from '@hackdevcode/dsh-tools/pipeline'
import { WorkflowError } from '@hackdevcode/dsh-workflow'
import type { WorkflowAgentInfo, WorkflowAgentOutcome, WorkflowResult, WorkflowRun } from '@hackdevcode/dsh-workflow'
import type {} from '@hackdevcode/dsh-working-directory'
import type { Agent } from '@hackdevcode/dsh-agent'
import { createWorkflowRecorder } from '@hackdevcode/dsh-tool-workflow'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import type { ContextFormed } from '@hackdevcode/dsh-llm'
import { MAX_CUSTOM_INSTRUCTIONS_CHARS, renderCustomInstructions } from '@hackdevcode/dsh-system-prompt'
import { HACKDEV_META, HACKDEV_REVIEW_META, HACKDEV_REVIEW_SCRIPT, HACKDEV_SCRIPT } from './script.ts'
import { HACKDEV_SWARM_META, HACKDEV_SWARM_SCRIPT } from './swarm.ts'
import { HACKDEV_ROUNDTABLE_META, HACKDEV_ROUNDTABLE_SCRIPT } from './roundtable.ts'
import { compactReport, renderReport, renderRoundtable } from './render.ts'
import { describeHost, detectHost } from './host.ts'
import { worktreeHostFunctions } from '@hackdevcode/dsh-hackdev-worktree'

import type { HackDevReport, RoundtableReport } from './render.ts'

/** The host is detected once, when the app starts, and described to every agent. */
const HOST_DESCRIPTION = describeHost(detectHost())

/**
 * The mission tools are offered only to an agent the person talks to. An agent inside a mission or swarm, or any other
 * delegated agent, does its own part directly: starting a mission of its own would run the whole pipeline again.
 */
/** The mission tools, offered only to a person's own agents: a mission member never starts another mission. */
const MISSION_TOOL_NAMES = ['hackdev', 'hackdev_swarm', 'hackdev_roundtable', 'hackdev_review'] as const

/**
 * Labels of the pipeline roles that plan, check or report: the council, the splitter, the fact-checker, the
 * integrator, the chronicler, the swarm coordinator, the roundtable and the gate selector. Builders, gates,
 * verifiers and the merge manager change files and are not listed.
 */
export const READ_ONLY_ROLE
  = /^(?:Council: |Splitter: |Fact-checker |Integrator |Chronicler$|@coordinator: |Roundtable: |Sentinel: )/u

/** What a read-only role is told when it tries to edit a project file, run an unproven command or use an unknown tool. */
export const READ_ONLY_REFUSAL = 'Your role is read-only: it does not change the project\'s files or run commands that '
  + 'may change them; only notes under .hackdev may be written. To look at something, use read, glob or grep, or one plain read command per call, '
  + 'such as ls or git status, without quotes, pipes, redirection, ; or &&. Finish your own part and report; the builders make the changes.'

/** What a read-only role is told when it tries to hand work to, message or steer other agents. */
export const DELEGATION_REFUSAL = 'Your role does not start, message or control other agents or workflows. Finish your '
  + 'own part and report; the pipeline starts the builders.'

/** Tools that start other agents, through which a read-only role could still have the project changed. */
const DELEGATION_TOOLS = new Set(['workflow', 'subagent', 'subagent_fork', 'fork_agent'])

/** Tools that message, interrupt or assign work to other agents; a read-only role must not steer them either. */
const AGENT_CONTROL_TOOLS = new Set([
  'send_message', 'session_send_message', 'interrupt_agent', 'select_agent_model',
  'team_task_create', 'team_task_update',
])

/** Tools proven to only read or observe; anything not listed is refused for a read-only role. */
const READ_ONLY_TOOLS = new Set([
  'read', 'read_image', 'read_audio', 'read_video', 'glob', 'grep', 'code_search', 'lsp',
  'web_search', 'web_fetch', 'skill', 'load_tools', 'tool_search',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'compare_images', 'inspect_image', 'view_page', 'memory_recall', 'earlier_conversation',
  'list_agents', 'wait_agent', 'board_wait', 'list_subagent_models', 'team_task_list', 'team_task_get',
  'schedule_list', 'schedule_view', 'get_goal', 'job_list', 'job_output',
  // Records the role's own schema-checked answer; without it a planning or reporting role cannot hand in its result.
  STRUCTURED_OUTPUT_TOOL,
])

/** Shell tools whose command is checked by the read-only allowlist. */
const SHELL_TOOLS = new Set(['bash', 'pwsh'])

/**
 * Characters that introduce a second command, redirection, expansion, quoting, globbing or code execution in a shell.
 * Globbing is refused because an expanded filename that starts with `-` becomes an option to the called program.
 */
const SHELL_SPECIAL = /[\0\r\n;&|<>`$(){}'"*?!\[\]]/u

/** Flags of `hostname` that only print the configured name; its positional and -F/-b forms change the system. */
const HOSTNAME_READ_FLAGS = new Set([
  '-s', '--short', '-f', '--fqdn', '--long', '-d', '--domain', '-i', '--ip-address', '-I', '--all-ip-addresses',
  '-y', '--yp', '--nis', '-h', '--help', '-V', '--version',
])

/** Read-only Git subcommands, before the subcommand's own arguments are screened. */
const GIT_READ_SUBCOMMANDS = new Set([
  'status', 'diff', 'log', 'show', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list',
  'blame', 'annotate', 'shortlog', 'describe', 'cat-file', 'show-ref', 'for-each-ref', 'name-rev',
  'diff-tree', 'diff-index', 'diff-files', 'merge-base', 'check-ignore', 'check-attr', 'count-objects',
  'whatchanged', 'range-diff',
])

/** Flags that make `git branch` list branches instead of creating, moving or deleting one. */
const GIT_BRANCH_READ_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--list', '-l', '--show-current',
])

/**
 * Git options that write a file or run a configured command. Git accepts unambiguous long-option prefixes, so a
 * candidate such as `--textc` for `--textconv` or `--out` for `--output` is refused as well as the full name.
 */
const GIT_FORBIDDEN_LONG = [
  '--output', '--ext-diff', '--textconv', '--filters', '--exec', '--paginate', '--show-signature',
  '--open-files-in-pager',
]

/** Flags that only display or search a POSIX utility's output, never write a file. */
const POSIX_READ_TOOLS = new Set([
  'ls', 'dir', 'pwd', 'cat', 'head', 'tail', 'wc', 'stat', 'file', 'grep', 'egrep', 'fgrep', 'rg',
  'cut', 'tr', 'nl', 'od', 'hexdump', 'base64', 'strings', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum',
  'diff', 'cmp', 'comm', 'tree', 'du', 'df', 'which', 'whereis', 'echo', 'printf', 'basename', 'dirname',
  'realpath', 'readlink', 'test', 'uname', 'hostname', 'whoami', 'id', 'jq', 'find',
])

/** PowerShell cmdlets and aliases proven to read or print only, mapped to their allowed parameter names. */
const PWSH_READ_COMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['get-childitem', new Set(['path', 'literalpath', 'filter', 'include', 'exclude', 'recurse', 'depth', 'file', 'directory', 'hidden', 'force', 'name', 'attributes', 'erroraction', 'warningaction', 'informationaction', 'verbose', 'debug', 'outbuffer', 'pipelinevariable'])],
  ['gci', new Set(['path', 'literalpath', 'filter', 'include', 'exclude', 'recurse', 'depth', 'file', 'directory', 'hidden', 'force', 'name', 'attributes', 'erroraction', 'warningaction', 'informationaction', 'verbose', 'debug', 'outbuffer', 'pipelinevariable'])],
  ['dir', new Set(['path', 'literalpath', 'filter', 'include', 'exclude', 'recurse', 'depth', 'file', 'directory', 'hidden', 'force', 'name', 'attributes', 'erroraction', 'warningaction', 'informationaction', 'verbose', 'debug', 'outbuffer', 'pipelinevariable'])],
  ['ls', new Set(['path', 'literalpath', 'filter', 'include', 'exclude', 'recurse', 'depth', 'file', 'directory', 'hidden', 'force', 'name', 'attributes', 'erroraction', 'warningaction', 'informationaction', 'verbose', 'debug', 'outbuffer', 'pipelinevariable'])],
  ['get-content', new Set(['path', 'literalpath', 'raw', 'totalcount', 'head', 'tail', 'first', 'last', 'readcount', 'encoding', 'delimiter', 'force', 'asbytestream', 'erroraction', 'verbose', 'debug'])],
  ['gc', new Set(['path', 'literalpath', 'raw', 'totalcount', 'head', 'tail', 'first', 'last', 'readcount', 'encoding', 'delimiter', 'force', 'asbytestream', 'erroraction', 'verbose', 'debug'])],
  ['cat', new Set(['path', 'literalpath', 'raw', 'totalcount', 'head', 'tail', 'first', 'last', 'readcount', 'encoding', 'delimiter', 'force', 'asbytestream', 'erroraction', 'verbose', 'debug'])],
  ['type', new Set(['path', 'literalpath', 'raw', 'totalcount', 'head', 'tail', 'first', 'last', 'readcount', 'encoding', 'delimiter', 'force', 'asbytestream', 'erroraction', 'verbose', 'debug'])],
  ['get-item', new Set(['path', 'literalpath', 'force', 'erroraction', 'verbose', 'debug'])],
  ['gi', new Set(['path', 'literalpath', 'force', 'erroraction', 'verbose', 'debug'])],
  ['get-itemproperty', new Set(['path', 'literalpath', 'name', 'erroraction', 'verbose', 'debug'])],
  ['gp', new Set(['path', 'literalpath', 'name', 'erroraction', 'verbose', 'debug'])],
  ['select-string', new Set(['pattern', 'path', 'literalpath', 'simplematch', 'casesensitive', 'notmatch', 'allmatches', 'context', 'encoding', 'list', 'quiet', 'raw', 'erroraction', 'verbose'])],
  ['sls', new Set(['pattern', 'path', 'literalpath', 'simplematch', 'casesensitive', 'notmatch', 'allmatches', 'context', 'encoding', 'list', 'quiet', 'raw', 'erroraction', 'verbose'])],
  ['test-path', new Set(['path', 'literalpath', 'pathtype', 'isvalid', 'erroraction'])],
  ['resolve-path', new Set(['path', 'literalpath', 'relative', 'relativebasepath', 'erroraction'])],
  ['get-location', new Set([])],
  ['pwd', new Set([])],
  ['gl', new Set([])],
  ['get-command', new Set(['name', 'all', 'commandtype', 'module', 'verb', 'noun', 'totalcount', 'erroraction'])],
  ['gcm', new Set(['name', 'all', 'commandtype', 'module', 'verb', 'noun', 'totalcount', 'erroraction'])],
  ['get-filehash', new Set(['path', 'literalpath', 'algorithm', 'erroraction', 'verbose'])],
  ['get-process', new Set(['name', 'id', 'computername', 'erroraction'])],
  ['gps', new Set(['name', 'id', 'computername', 'erroraction'])],
  ['write-output', new Set(['inputobject', 'noenumerate'])],
  ['echo', new Set(['inputobject', 'noenumerate'])],
])

/** A plain record argument, or undefined when the tool was called with something else. */
function argumentsRecord(args: unknown): Record<string, unknown> | undefined {
  return typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : undefined
}

/** Why an edit-like file tool cannot write the requested path, or undefined when it is inside .hackdev. */
function notesWriteRefusal(args: unknown, key: string): string | undefined {
  const argsRecord = argumentsRecord(args)
  const path = argsRecord?.[key]
  return typeof path === 'string' && isNotesPath(path) ? undefined : READ_ONLY_REFUSAL
}

/** Check `str_replace_editor`: views are read-only, and mutations may write only notes. */
function editorRefusal(args: unknown): string | undefined {
  const argsRecord = argumentsRecord(args)
  if (argsRecord === undefined) return READ_ONLY_REFUSAL
  const command = argsRecord['command']
  const path = argsRecord['path']
  if (typeof path !== 'string' || path.trim().length === 0) return READ_ONLY_REFUSAL
  if (command === 'view') return undefined
  if (command === 'create' || command === 'str_replace' || command === 'insert') return isNotesPath(path) ? undefined : READ_ONLY_REFUSAL
  return READ_ONLY_REFUSAL
}

/**
 * Check every file operation in an `apply_patch` input. The patch parser itself is strict; here a patch is allowed
 * only when its markers are well formed and every Add, Update, Delete or Move path is a notes path.
 */
function patchRefusal(args: unknown): string | undefined {
  const input = argumentsRecord(args)?.['input']
  if (typeof input !== 'string') return READ_ONLY_REFUSAL
  let lines = input.trim().split(/\r?\n/u).map(line => line.trim())
  const first = lines[0]
  const last = lines.at(-1)
  if (first !== undefined && ['<<EOF', "<<'EOF'", '<<"EOF"'].includes(first)
    && last !== undefined && last.endsWith('EOF') && lines.length >= 4) {
    lines = lines.slice(1, -1)
  }
  if (lines[0] !== '*** Begin Patch' || lines.at(-1) !== '*** End Patch') return READ_ONLY_REFUSAL
  const prefixes = ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']
  for (const line of lines) {
    for (const prefix of prefixes) {
      if (!line.startsWith(prefix)) continue
      const target = line.slice(prefix.length).trim()
      if (target.length === 0 || !isNotesPath(target)) return READ_ONLY_REFUSAL
      break
    }
  }
  return undefined
}

/** Whether a Git subcommand and its arguments cannot write files or run arbitrary programs. */
function safeGitArguments(args: readonly string[]): boolean {
  let index = 0
  for (;;) {
    const flag = args[index]
    if (flag === undefined || !flag.startsWith('-')) break
    if (flag === '--no-pager') { index += 1; continue }
    if (flag === '--version') return args.length === index + 1
    return false
  }
  const subcommand = args[index]
  if (subcommand === undefined) return false
  const rest = args.slice(index + 1)
  if (subcommand === 'branch') {
    return rest.every(arg => GIT_BRANCH_READ_FLAGS.has(arg)
      || /^--(?:format|sort|contains|no-contains|merged|no-merged|points-at|column)=/u.test(arg))
  }
  if (subcommand === 'remote') return rest.length === 0 || rest.every(arg => arg === '-v' || arg === '--verbose')
  if (subcommand === 'tag') return rest.length === 0
  if (!GIT_READ_SUBCOMMANDS.has(subcommand)) return false
  return rest.every((arg) => {
    if (arg.startsWith('-O')) return false
    if (!arg.startsWith('--')) return true
    const name = arg.split('=', 1)[0] ?? arg
    if (name.startsWith('---')) return false
    if (name.length <= 2) return true
    return !GIT_FORBIDDEN_LONG.some(option => option.startsWith(name) || name.startsWith(option))
  })
}

/** Whether a POSIX read-only utility invocation avoids its write or execution flags. */
function safePosixArguments(program: string, args: readonly string[]): boolean {
  if (program === 'find') {
    return args.every((arg) => {
      const lower = arg.toLowerCase()
      return !(lower === '-delete' || lower.startsWith('-exec') || lower.startsWith('-ok')
        || lower.startsWith('-fprint') || lower === '-fls')
    })
  }
  if (program === 'rg') {
    return args.every(arg => !(arg === '--pre' || arg.startsWith('--pre=') || arg === '--pre-glob'
      || arg.startsWith('--pre-glob=') || arg === '--search-zip' || arg === '--search-zip=true'
      || (/^-[^-]/u.test(arg) && arg.includes('z'))))
  }
  if (program === 'file') {
    return args.every(arg => arg !== '--compile' && !arg.startsWith('--compile=')
      && !(/^-[^-]/u.test(arg) && arg.includes('C')))
  }
  if (program === 'tree') {
    return args.every(arg => !arg.startsWith('--output') && !(/^-[^-]/u.test(arg) && arg.includes('o')))
  }
  if (program === 'base64') {
    return args.every(arg => arg !== '--output' && !arg.startsWith('--output=') && !(/^-[^-]/u.test(arg) && arg.includes('o')))
  }
  if (program === 'hostname') {
    return args.every(arg => HOSTNAME_READ_FLAGS.has(arg))
  }
  if (program === 'diff') {
    // GNU diff paginates through `pr` on -l/--paginate, executing another program from PATH.
    return args.every(arg => arg !== '--paginate' && !(/^-[^-]/u.test(arg) && arg.includes('l')))
  }
  return true
}

/** Whether a PowerShell command name and its parameters are on the read-only allowlist. */
function safePwshArguments(program: string, args: readonly string[]): boolean {
  const allowed = PWSH_READ_COMMANDS.get(program)
  if (allowed === undefined) return false
  return args.every((arg) => {
    if (!arg.startsWith('-')) return true
    const colon = arg.indexOf(':')
    const name = (colon >= 0 ? arg.slice(0, colon) : arg).replace(/^-+/u, '').toLowerCase()
    return allowed.has(name)
  })
}

/** Check a bash or pwsh call: a single unquoted, unredirected allowlisted read-only command, never in the background. */
function shellRefusal(tool: string, args: unknown): string | undefined {
  const argsRecord = argumentsRecord(args)
  if (argsRecord === undefined || argsRecord['run_in_background'] === true) return READ_ONLY_REFUSAL
  const command = argsRecord['command']
  if (typeof command !== 'string') return READ_ONLY_REFUSAL
  const trimmed = command.trim()
  if (trimmed.length === 0 || SHELL_SPECIAL.test(trimmed)) return READ_ONLY_REFUSAL
  // In bash, a backslash escapes the next character, so `\-exec` or an escaped space would hide an argument or program name.
  if (tool === 'bash' && trimmed.includes('\\')) return READ_ONLY_REFUSAL
  const tokens = trimmed.split(/\s+/u)
  const rawProgram = tokens[0]
  if (rawProgram === undefined) return READ_ONLY_REFUSAL
  if (/[\\/]/u.test(rawProgram)) return READ_ONLY_REFUSAL
  const program = tool === 'pwsh' ? rawProgram.toLowerCase() : rawProgram
  const rest = tokens.slice(1)
  if (program === 'git') return safeGitArguments(rest) ? undefined : READ_ONLY_REFUSAL
  if (tool === 'pwsh') return safePwshArguments(program, rest) ? undefined : READ_ONLY_REFUSAL
  return POSIX_READ_TOOLS.has(program) && safePosixArguments(program, rest) ? undefined : READ_ONLY_REFUSAL
}

/**
 * Why a read-only role may not make a tool call: editing outside `.hackdev`, starting or steering other agents, running
 * an unproven command, or invoking any tool not proven read-only. Unknown tools are refused (fail-closed).
 * @param tool - the tool's name.
 * @param args - the call's arguments.
 * @returns the refusal, or `undefined` when the call is allowed.
 */
export function readOnlyRefusal(tool: string, args: unknown): string | undefined {
  if (DELEGATION_TOOLS.has(tool) || AGENT_CONTROL_TOOLS.has(tool)) return DELEGATION_REFUSAL
  if (tool === 'write' || tool === 'edit') return notesWriteRefusal(args, 'file_path')
  if (tool === 'str_replace_editor') return editorRefusal(args)
  if (tool === 'apply_patch') return patchRefusal(args)
  if (SHELL_TOOLS.has(tool)) return shellRefusal(tool, args)
  if (tool === 'team_board') {
    return argumentsRecord(args)?.['action'] === 'read' ? undefined : DELEGATION_REFUSAL
  }
  return READ_ONLY_TOOLS.has(tool) ? undefined : READ_ONLY_REFUSAL
}

/**
 * Whether a path is one of the mission's notes, inside a `.hackdev` directory, without climbing out of it.
 * @param path - the `file_path` a tool call names.
 * @returns whether a read-only role may write it.
 */
export function isNotesPath(path: string): boolean {
  const parts = path.split(/[\\/]+/u)
  return parts.includes('.hackdev') && !parts.includes('..')
}

/** Message source of the note that tells the agent to call the mission tool the person asked for. */
const NAMED_TOOL_SOURCE = 'hackdev-named-tool'

declare module '@hackdevcode/dsh-llm/types' {
  interface MessageSourceMap {
    'hackdev-named-tool': { kind: 'hackdev-named-tool' } & ContextFormed
  }
}

/**
 * "use hackdev", "call the hackdev_swarm tool", "use a swarm (hackdev_swarm)", "use a roundtable (hackdev_roundtable)":
 * a request for one tool by name.
 */
const NAMED_TOOL = new RegExp(String.raw`\b(?:use|call|run|start)\s+(?:the\s+|a\s+(?:swarm|roundtable)\s+\(\s*)?`
  + String.raw`(hackdev(?:_swarm|_review|_roundtable)?)\b(?![./\\-])`, 'iu')

/**
 * The note for a message that asks for a mission tool by name. Small local models often do such work themselves
 * instead; the note, placed just before the message, makes the request an instruction to call the tool.
 * @param text - the person's message.
 * @returns the note, or `undefined` when the message names no mission tool.
 */
export function namedToolNote(text: string): string | undefined {
  const tool = NAMED_TOOL.exec(text)?.[1]?.toLowerCase()
  if (tool === undefined) return undefined
  return `The next message asks for the \`${tool}\` tool by name. Your first action is one call to \`${tool}\`, with `
    + 'the request, in the person\'s own words, as the mission. Do not do the work yourself and do not ask first.'
}

export const name = 'tool-hackdev'
export const inject = ['tools', 'workflowEngine', 'subagents', 'systemPrompt', 'agents', 'workingDirectory']

/** Deployment policy for the fixed Hack Dev Code pipelines. */
export interface Config {
  /** Fresh structured-output provider used for every pipeline agent (default `spawn`). */
  subagentProvider?: string
  /** Deployment ceiling for planned tasks per wave (default 24). */
  maxTasks?: number
  /** Builder agents that may run at the same time (default 6). */
  maxParallel?: number
  /** Deployment ceiling for build waves per mission (default 3). */
  maxWaves?: number
  /** Optional image-capable model for the quality/UX gate; empty inherits the default route (default ''). */
  visionModel?: string
  /** Deployment ceiling for review-fix rounds after the first review of each gate (default 2). */
  maxFixRounds?: number
  /** Longest time one mission may take, in minutes (default 360); the workflow engine alone would stop it after 30. */
  maxMinutes?: number
  /** Maximum characters of shared memory placed in any one agent prompt (default 6000). */
  maxMemoryChars?: number
  /** Maximum characters in the parent-facing report (default 16384). */
  maxResultChars?: number
  /** Commands the fact-checker may re-run per wave (default 8). */
  maxFactChecks?: number
  /**
   * Where parallel builders work: `shared` (one workspace, disjoint owned paths) or `worktree` (each task in its
   * own git worktree, merged back one at a time; falls back to shared outside a git repository). Default `shared`.
   */
  builderIsolation?: 'shared' | 'worktree'
  /**
   * `full` lets the lead agent and every pipeline agent act without asking for approval; `bounded` keeps them
   * from destructive or irreversible actions and defers large additions to a person. Default `full`.
   */
  autonomy?: 'full' | 'bounded'
  /** Standing instructions from the user that every pipeline agent and the lead agent follow (default ''). */
  customInstructions?: string
  /**
   * Model each role runs on; empty inherits the conversation's model. `planner` leads (council, coordinator,
   * integrator, chronicler), `builder` builds (builders, swarm workers) and `verifier` audits (gates, fact-checker, swarm
   * verifiers), so a strong model can plan and audit while a lighter one builds.
   */
  models?: RoleModels
  /** Deployment ceiling for workers in one swarm (default 8). */
  maxWorkers?: number
  /** Deployment ceiling for swarm rounds: the first build plus the rounds that wake workers again (default 3). */
  maxSwarmRounds?: number
}

/** A model per pipeline role; empty inherits. */
export interface RoleModels {
  /** Model for the council, splitter, integrator, chronicler and swarm coordinator (default '', which inherits). */
  planner?: string
  /** Model for builders, worktree and merge managers and swarm workers (default '', which inherits). */
  builder?: string
  /** Model for the gates, the fact-checker and swarm verifiers (default '', which inherits). */
  verifier?: string
}

/** Schemastery configuration for the Hack Dev Code tools. */
export const Config: z<Config> = z.object({
  subagentProvider: z.string().default('spawn'),
  maxTasks: z.number().step(1).min(1).max(64).default(24),
  maxParallel: z.number().step(1).min(1).max(32).default(6),
  maxWaves: z.number().step(1).min(1).max(6).default(3),
  visionModel: z.string().default(''),
  maxFixRounds: z.number().step(1).min(0).max(6).default(2),
  maxMinutes: z.number().step(1).min(1).max(1440).default(360),
  maxMemoryChars: z.number().step(1).min(500).max(100_000).default(6000),
  maxResultChars: z.number().step(1).min(1000).max(Number.MAX_SAFE_INTEGER).default(16_384),
  maxFactChecks: z.number().step(1).min(1).max(40).default(8),
  builderIsolation: z.union(['shared', 'worktree'] as const).default('shared'),
  autonomy: z.union(['full', 'bounded'] as const).default('full'),
  customInstructions: z.string().role('textarea').default(''),
  models: z.object({
    planner: z.string().default(''),
    builder: z.string().default(''),
    verifier: z.string().default(''),
  }),
  maxWorkers: z.number().step(1).min(1).max(16).default(8),
  maxSwarmRounds: z.number().step(1).min(1).max(6).default(3),
})

/** Longest custom instruction text accepted, the same cap as the person's global instructions. */
const MAX_CUSTOM_INSTRUCTIONS = MAX_CUSTOM_INSTRUCTIONS_CHARS

/** Longest instruction text repeated inside each mission agent's task prompt. */
const MAX_INLINE_MISSION_INSTRUCTIONS = 6000

/** What a mission prompt says instead of a list too long to repeat in every task. */
const LONG_INSTRUCTIONS_POINTER = 'The custom instructions in your system prompt hold on this mission, for every message, file, command and report you produce.'

interface ResolvedConfig {
  readonly subagentProvider: string
  readonly maxTasks: number
  readonly maxParallel: number
  readonly maxWaves: number
  readonly visionModel: string
  readonly maxFixRounds: number
  readonly maxMinutes: number
  readonly maxMemoryChars: number
  readonly maxResultChars: number
  readonly maxFactChecks: number
  readonly builderIsolation: 'shared' | 'worktree'
  readonly autonomy: 'full' | 'bounded'
  readonly customInstructions: string
  readonly models: Required<RoleModels>
  readonly maxWorkers: number
  readonly maxSwarmRounds: number
}

/** A review gate the lead agent defines for one task. */
export interface CustomGateArg {
  /** Short name, such as "Performance budget". */
  name: string
  /** Exactly what the gate must check. */
  check: string
  /** Whether the gate must look at the interface through screenshots. */
  visual?: boolean
}

/** The lead agent's gate choice; omitted fields leave the choice to the pipeline. */
interface GateArgs {
  gates?: string[]
  customGates?: CustomGateArg[]
}

/** The built-in review gates, in the order they run. */
export const BUILTIN_GATES = ['verifier', 'quality', 'security'] as const

/** Custom gates one run may add (mirrors MAX_CUSTOM_GATES in the script). */
export const MAX_CUSTOM_GATES = 3

/** Tool parameters through which the lead agent chooses the gates and adds its own. */
const GATE_PARAMETERS = {
  gates: {
    type: 'array',
    items: { type: 'string', enum: BUILTIN_GATES },
    description: 'Optional: the built-in gates this work needs, chosen from verifier (build, tests, runtime errors; whenever code '
      + 'changed), quality (code quality and screenshots of a user interface) and security (untrusted input, network, credentials, '
      + 'shell or dependencies). Omit to let the pipeline choose from what changed; list only the gates the work needs.',
  },
  customGates: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', required: true, description: 'Short name, such as Performance budget.' },
        check: { type: 'string', required: true, description: 'Exactly what this gate must check and prove.' },
        visual: { type: 'boolean', description: 'True when the gate must look at the interface through screenshots.' },
      },
    },
    description: `Optional: up to ${String(MAX_CUSTOM_GATES)} gates of your own for checks no built-in gate covers, such as a `
      + 'performance budget, accessibility conformance, migration correctness or API compatibility. Each reviews, fixes and re-verifies.',
  },
} as const

/** The checked gate choice as the script receives it (plain JSON). */
export type ResolvedGateArgs = {
  gates?: string[]
  customGates?: { name: string; check: string; visual: boolean }[]
}

/**
 * Check the lead agent's gate choice and shape it for the script.
 * @param args - the tool arguments.
 * @param needsOne - whether an explicit choice must name at least one gate (a review that runs none does nothing).
 * @returns the choice to pass on; absent fields leave the choice to the pipeline.
 * @throws {ToolArgsError} when a gate name is unknown, a custom gate lacks a name or check, or too many custom gates are given.
 */
export function resolveGateArgs(args: GateArgs, needsOne = false): ResolvedGateArgs {
  const out: ResolvedGateArgs = {}
  if (args.gates !== undefined) {
    const unknown = args.gates.filter(gate => !(BUILTIN_GATES as readonly string[]).includes(gate))
    if (unknown.length > 0) {
      throw new ToolArgsError([
        `unknown gate ${unknown.join(', ')}; choose from ${BUILTIN_GATES.join(', ')} or add a custom gate`,
      ])
    }
    out.gates = [...new Set(args.gates)]
  }
  if (args.customGates !== undefined) {
    if (args.customGates.length > MAX_CUSTOM_GATES) {
      throw new ToolArgsError([
        `at most ${String(MAX_CUSTOM_GATES)} custom gates may be added, got ${String(args.customGates.length)}`,
      ])
    }
    for (const gate of args.customGates) {
      if (gate.name.trim() === '' || gate.check.trim() === '') {
        throw new ToolArgsError(['every custom gate needs a name and a check'])
      }
    }
    out.customGates = args.customGates.map(gate => ({ name: gate.name.trim(), check: gate.check.trim(), visual: gate.visual === true }))
  }
  if (needsOne && out.gates?.length === 0 && (out.customGates?.length ?? 0) === 0) {
    throw new ToolArgsError([
      'gates is empty and no custom gate was given: name at least one gate, or omit gates to let the review choose',
    ])
  }
  return out
}

interface SwarmArgs extends GateArgs {
  mission: string
  maxWorkers?: number
  maxRounds?: number
  review?: boolean
  notes?: string
  coordinatorModel?: string
  workerModel?: string
  verifierModel?: string
}

interface RoundtableArgs {
  question: string
  agents?: number
  rounds?: number
  notes?: string
  captainModel?: string
  memberModel?: string
}

interface MissionArgs extends GateArgs {
  mission: string
  maxTasks?: number
  maxFixRounds?: number
  maxWaves?: number
}

interface ReviewArgs extends GateArgs {
  mission: string
  focus?: string
  maxFixRounds?: number
}

const POLICY = [
  'Hack Dev Code operating policy.',
  '- For a substantial build, feature, migration or multi-file bug-fix request, one whose parts several specialists could build at the same time, call the hackdev tool with the full mission instead of working alone. A single page, script, document, slide deck or workbook is not one: make it yourself. The tool works like this: it sizes a team of specialist agents to the mission, builds in parallel waves with a shared blackboard and project map, fact-checks every claim, then runs the independent gates the work needs (syntax/logic/runtime verifier, quality and UI/UX reviewer with screenshots, security reviewer, and any custom gate) that fix what they find, and keeps iterating until every acceptance criterion is met or the wave budget is spent. Relay its report faithfully, including unmet criteria, open issues, limitations and items needing human approval.',
  '- Gates cost several agent runs each, so they run only when needed: you may name the built-in gates the work needs in gates, and add customGates of your own for a check no built-in gate covers (a performance budget, accessibility, a migration, API compatibility, a domain rule). Leave gates out to let the pipeline choose from what changed.',
  '- When the person asks for a swarm (or types /swarm), or wants a team of agents working in parallel that they can follow on one message board, call hackdev_swarm instead: a coordinator names the workers and briefs each one (what it owns, what it must not touch, what done means), the workers build in parallel and post diffs, tests and questions to the shared board, and adversarial verifiers send problems back to the worker that wrote the code. If the person names a model for the coordinator, the workers or the verifiers, pass it. Relay the coordinator\'s report and the unresolved problems faithfully.',
  '- When the person wants a hard question answered, a decision made, an approach reviewed or a root cause found, and several independent views checked against each other would help (or asks for a roundtable, a council or a heavy/multi-agent answer, or types /roundtable), call hackdev_roundtable: a captain and specialists for facts, logic and the contrary view share findings on one board, challenge each other over a few rounds and agree on an answer; members only investigate and never change files. Pass agents 8 to 16 for a very hard question. Relay the answer, the disputes and any dissent faithfully.',
  '- For small edits you make yourself, a check you ran is enough: run the tests or the program, wrong input included, read the result, and finish. Call hackdev_review only when the person asks for a review, when you could not run a real check, or when a mistake would be costly and your check cannot show it: sign-in and permissions, secrets, input from the network, payments, changing or deleting data people already have, or a redesigned user interface. A script, a command line tool or a local file it keeps is no such case. Name the gates those edits need (for example only verifier for a backend fix), or leave gates out and a gate selector chooses from the changes.',
  '- Never claim software is finished, secure or unhackable on your own say-so: cite the check or gate that shows it, and state residual risk honestly.',
].join('\n')

/** Policy line under bounded autonomy: destructive actions wait for the person. */
const BOUNDED_POLICY = '- Never take destructive or irreversible actions (deploys, force-pushes, deletions outside the workspace, secret handling) without the human approving them first.'
/** Policy line under full autonomy: act without asking, keep secrets private. */
const FULL_POLICY = '- You may act on your own without asking for approval: run any command, change any file and use the desktop and browser as the task needs. Keep secrets private and report what you did.'

const MISSION_DESCRIPTION = 'Run the full Hack Dev Code pipeline for one mission: a planning council maps the project and decomposes the mission '
  + 'into a team of specialist tasks sized to its complexity; parallel builder agents execute the dependency graph with a shared blackboard, '
  + 'unfinished tasks are re-split, and a fact-checker re-verifies claimed files and evidence; the gate agents the work needs then verify '
  + '(syntax, logic and runtime errors), review quality and UI/UX visually with screenshots, audit and harden security, or run custom checks '
  + 'you define, fixing what they find (the planner chooses them unless you pass gates); an integrator '
  + 'checks every acceptance criterion and starts follow-up waves for unmet ones. Writes .hackdev/RUN_REPORT.md, .hackdev/PROGRESS.md, '
  + '.hackdev/PROJECT_MAP.md and long-term .hackdev/MEMORY.md. Use for any substantial build, feature or multi-file fix. '
  + 'The call blocks until the whole pipeline settles and returns an evidence-based report.'

const ROUNDTABLE_DESCRIPTION = 'Put one question to a roundtable of agents that think it through together and talk until they agree: a captain '
  + 'leads, and specialists each take an angle (facts and evidence; logic, math and code; the contrary view), with more agents staffing each '
  + 'angle several times. Every member posts findings, questions, support and challenges to one shared board, reads what the others found, '
  + 'answers the questions put to it and revises its answer over a few rounds; the captain puts open points to the right member and ends the '
  + 'discussion once disagreements are settled, then writes the final answer with what was agreed, how each dispute was resolved and any '
  + 'dissent. Members only investigate; they never change the project. Use for hard questions, decisions, reviews of an approach, root-cause '
  + 'analysis and anything that benefits from several independent views checked against each other. The call blocks until the answer is ready.'

const SWARM_DESCRIPTION = 'Run a swarm for one mission: a coordinator maps the project, names a team of workers and gives each a brief (what it owns, '
  + 'what it must not touch, what done means); the workers build in parallel, each in its own worktree when isolation is on, and coordinate only '
  + 'through one shared message board (assignments, questions, diff summaries, test results); one adversarial verifier per two to four workers '
  + 're-runs the tests, challenges every diff and sends problems back to the worker that wrote the code, which wakes it for another round; the '
  + 'coordinator answers questions between rounds and finally checks every acceptance criterion. Writes .hackdev/swarm/BOARD.md, '
  + '.hackdev/RUN_REPORT.md and .hackdev/PROGRESS.md. Every worker is a full agent, so a swarm uses far more model quota than one conversation: '
  + 'use it for builds that really split into parallel pieces, or when the person asks for a swarm. The call blocks until the swarm settles.'

const REVIEW_DESCRIPTION = 'Run only the Hack Dev Code gates the current workspace needs: a verifier for syntax, logic and runtime errors, '
  + 'a quality and UI/UX reviewer that captures and views screenshots of the interface, a security reviewer that hardens weaknesses, and up to '
  + `${String(MAX_CUSTOM_GATES)} custom gates you define. Name the gates in gates, or leave it out and a gate selector inspects the changes and `
  + 'chooses. Each gate fixes what it finds and re-verifies; several gates audit in parallel and then fix one after the other. Use after '
  + 'small edits you made yourself, before declaring the work complete.'

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const resolved: ResolvedConfig = {
    subagentProvider: config.subagentProvider ?? 'spawn',
    maxTasks: config.maxTasks ?? 24,
    maxParallel: config.maxParallel ?? 6,
    maxWaves: config.maxWaves ?? 3,
    visionModel: config.visionModel ?? '',
    maxFixRounds: config.maxFixRounds ?? 2,
    maxMinutes: config.maxMinutes ?? 360,
    maxMemoryChars: config.maxMemoryChars ?? 6000,
    maxResultChars: config.maxResultChars ?? 16_384,
    maxFactChecks: config.maxFactChecks ?? 8,
    builderIsolation: config.builderIsolation ?? 'shared',
    autonomy: config.autonomy ?? 'full',
    customInstructions: (config.customInstructions ?? '').trim().slice(0, MAX_CUSTOM_INSTRUCTIONS),
    models: {
      planner: (config.models?.planner ?? '').trim(),
      builder: (config.models?.builder ?? '').trim(),
      verifier: (config.models?.verifier ?? '').trim(),
    },
    maxWorkers: config.maxWorkers ?? 8,
    maxSwarmRounds: config.maxSwarmRounds ?? 3,
  }
  if (!Number.isSafeInteger(resolved.maxWorkers) || resolved.maxWorkers < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxWorkers must be a positive safe integer',
    )
  }
  if (!Number.isSafeInteger(resolved.maxSwarmRounds) || resolved.maxSwarmRounds < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxSwarmRounds must be a positive safe integer',
    )
  }
  if (resolved.subagentProvider.length === 0 || resolved.subagentProvider !== resolved.subagentProvider.trim()) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'subagentProvider must be a non-empty normalized string',
    )
  }
  if (!Number.isSafeInteger(resolved.maxTasks) || resolved.maxTasks < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxTasks must be a positive safe integer',
    )
  }
  if (!Number.isSafeInteger(resolved.maxParallel) || resolved.maxParallel < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxParallel must be a positive safe integer',
    )
  }
  if (!Number.isSafeInteger(resolved.maxWaves) || resolved.maxWaves < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxWaves must be a positive safe integer',
    )
  }
  if (resolved.visionModel !== resolved.visionModel.trim()) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'visionModel must be a normalized string',
    )
  }
  if (!Number.isSafeInteger(resolved.maxFixRounds) || resolved.maxFixRounds < 0) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxFixRounds must be a non-negative safe integer',
    )
  }
  if (!Number.isSafeInteger(resolved.maxMemoryChars) || resolved.maxMemoryChars < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxMemoryChars must be a positive safe integer',
    )
  }
  if (!Number.isSafeInteger(resolved.maxResultChars) || resolved.maxResultChars < 1) {
    throw /* plain-error: Plugin load-time config validation contract. */ new TypeError(
      'maxResultChars must be a positive safe integer',
    )
  }
  return resolved
}

/**
 * Resolve one model-selected cap against its deployment ceiling. More than the ceiling means "as much as allowed".
 * @param label - the cap's name, for the error.
 * @param requested - what the model asked for, if anything.
 * @param ceiling - the deployment's ceiling, used when nothing was asked.
 * @param min - the smallest value accepted.
 * @returns the cap to run with.
 * @throws {ToolArgsError} when the request is not an integer of at least `min`.
 */
export function resolveCap(label: string, requested: number | undefined, ceiling: number, min: number): number {
  const value = requested ?? ceiling
  if (!Number.isSafeInteger(value) || value < min) {
    throw new ToolArgsError([`${label} must be a safe integer of at least ${min}`])
  }
  return Math.min(value, ceiling)
}

/** Follow-up waves plan at most this many tasks (mirrors FOLLOW_UP_CAP in the script). */
export const FOLLOW_UP_TASK_CAP = 8

/** Worst-case agents per task: builder, splitter, then up to four subtasks (or one retry). */
export const AGENTS_PER_TASK = 6

/** The engine's default total-agent ceiling; budgets never ask for more. */
export const ENGINE_AGENT_CEILING = 1000

/**
 * Worst-case agents of one gate stage: the gate selector, the verifier and the regression pass with maxFixRounds + 1
 * rounds each, and quality, security and every custom gate with an audit plus maxFixRounds + 1 fix rounds each.
 * @param maxFixRounds - extra review-fix rounds per gate.
 * @returns the agents one gate stage may start.
 */
export function gateBudget(maxFixRounds: number): number {
  const rounds = maxFixRounds + 1
  return 1 + 2 * rounds + (2 + MAX_CUSTOM_GATES) * (rounds + 1)
}

/**
 * Worst-case agent count. Council: analyst, scout, planner and two retries. Gates
 * per wave: {@link gateBudget}. Each wave
 * adds a fact-checker and an integrator; follow-up waves plan at most
 * FOLLOW_UP_TASK_CAP tasks. One chronicler at the end.
 * @param maxTasks - tasks the first wave may plan.
 * @param maxFixRounds - extra review-fix rounds per gate.
 * @param withBuild - false for a gate-only review.
 * @param maxWaves - build waves allowed.
 * @param isolated - whether each task gets a worktree, which may need a merge resolver.
 * @returns the agent ceiling for the run, at most the engine's own.
 */
export function agentBudget(maxTasks: number, maxFixRounds: number, withBuild: boolean, maxWaves = 1, isolated = false): number {
  const gates = gateBudget(maxFixRounds)
  const chronicle = 1
  if (!withBuild) return Math.min(ENGINE_AGENT_CEILING, gates + chronicle)
  // Host code creates and merges an isolated task's worktree; only a merge git cannot finish starts a resolver.
  const perTask = AGENTS_PER_TASK + (isolated ? 1 : 0)
  const wave = (tasks: number): number => perTask * tasks + 1 + gates + 1
  const later = Math.min(maxTasks, FOLLOW_UP_TASK_CAP)
  return Math.min(ENGINE_AGENT_CEILING, 5 + wave(maxTasks) + (maxWaves - 1) * wave(later) + chronicle)
}

/** Workers one swarm verifier reviews (mirrors WORKERS_PER_VERIFIER in the swarm script). */
export const WORKERS_PER_VERIFIER = 3

/**
 * Worst-case agent count of a swarm. The coordinator forms the swarm in at most three attempts; every round runs
 * each worker (plus a merge resolver when isolated and git cannot merge it), one coordinator answer turn and the verifiers;
 * the coordinator's final report and the chronicler close it. `review` adds the gates' worst case.
 * @param maxWorkers - workers the coordinator may add.
 * @param maxRounds - rounds the swarm may run.
 * @param isolated - whether each worker gets a worktree, which may need a merge resolver.
 * @param review - whether the review gates run on the merged result.
 * @param maxFixRounds - extra review-fix rounds per gate, used with `review`.
 * @returns the agent ceiling for the run, at most the engine's own.
 */
export function swarmBudget(maxWorkers: number, maxRounds: number, isolated: boolean, review = false, maxFixRounds = 0): number {
  const perRound = maxWorkers * (isolated ? 2 : 1) + 1 + Math.ceil(maxWorkers / WORKERS_PER_VERIFIER)
  const gates = review ? gateBudget(maxFixRounds) : 0
  return Math.min(ENGINE_AGENT_CEILING, 3 + maxRounds * perRound + gates + 1 + 1)
}

/**
 * Agent budget of one roundtable: each specialist runs once per round, the captain steers after every round (including
 * the last) and writes the final answer.
 * @param members - all members, captain included.
 * @param rounds - discussion rounds.
 * @returns the cap on agents the run may start.
 */
export function roundtableBudget(members: number, rounds: number): number {
  return Math.min(ENGINE_AGENT_CEILING, (members - 1) * rounds + rounds + 1)
}

/** Require the configured route to mean a genuinely fresh structured child. */
function requireFreshProvider(ctx: Context, providerName: string): SubagentProvider {
  const provider = ctx.subagents.getProvider(providerName)
  if (provider === undefined) {
    throw new ToolContextUnavailableError(`Hack Dev Code subagent provider "${providerName}" is not registered`)
  }
  if (!provider.capabilities.outputSchema) {
    throw new ToolContextUnavailableError(`Hack Dev Code subagent provider "${providerName}" does not support structured output`)
  }
  if (provider.inheritsParentContext) {
    throw new ToolContextUnavailableError(
      `Hack Dev Code subagent provider "${providerName}" inherits parent context; a fresh provider is required`,
    )
  }
  return provider
}

/** One agent of a run as its start and end events reported it; no outcome means it has not ended. */
export interface RunMember extends Pick<WorkflowAgentInfo, 'label' | 'phase'> {
  /** How the agent ended. */
  outcome?: WorkflowAgentOutcome
}

/** Agents named in the error of a run that ended early. */
const MAX_LISTED_MEMBERS = 40

/** Longest account of the agents of a run that ended early, in characters. */
export const MAX_MEMBERS_CHARS = 3_000

/** Longest label or phase quoted for one agent. */
const MAX_MEMBER_NAME_CHARS = 100

const MEMBERS_HEADING = 'Agents of this run ("finished" means the agent ended normally, not that its work was verified):'

const MEMBERS_ADVICE = 'Finished agents may already have changed files. Check the project (git status, and git worktree list '
  + 'if isolation was on) and .hackdev/PROGRESS.md if it exists. If this work is still wanted, '
  + 'continue from there instead of starting again.'

/**
 * Describe the agents of a run that ended early, so the lead agent continues their work instead of redoing it.
 * Unfinished agents come first, then failed ones, then finished ones with the newest first.
 * @param members - the run's agents in the order they started.
 * @returns at most {@link MAX_MEMBERS_CHARS} characters, or an empty string when no agent started.
 */
export function describeMembers(members: readonly RunMember[]): string {
  if (members.length === 0) return ''
  const newest = members.toReversed()
  const ordered = [
    ...newest.filter(member => member.outcome === undefined || member.outcome === 'cancelled')
      .map(member => ({ member, state: 'stopped before finishing' })),
    ...newest.filter(member => member.outcome === 'failed').map(member => ({ member, state: 'failed' })),
    ...newest.filter(member => member.outcome === 'completed').map(member => ({ member, state: 'finished' })),
  ]
  // The reserve holds the line that counts the agents left out, and the line breaks.
  let room = MAX_MEMBERS_CHARS - MEMBERS_HEADING.length - MEMBERS_ADVICE.length - 40
  const lines: string[] = []
  for (const { member, state } of ordered.slice(0, MAX_LISTED_MEMBERS)) {
    const phase = memberName(member.phase ?? '')
    const line = `- ${state}: ${memberName(member.label)}${phase.length === 0 ? '' : ` [${phase}]`}`
    room -= line.length + 1
    if (room < 0) break
    lines.push(line)
  }
  const omitted = ordered.length - lines.length
  if (omitted > 0) lines.push(`- and ${omitted} more`)
  return [MEMBERS_HEADING, ...lines, MEMBERS_ADVICE].join('\n')
}

/** One line of a label or phase, cut to its longest quoted form. */
function memberName(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > MAX_MEMBER_NAME_CHARS ? `${line.slice(0, MAX_MEMBER_NAME_CHARS).toWellFormed()}...` : line
}

/** A non-clean workflow finish is an error, never a partial success; it names what the run's agents did. */
function stopReasonError(result: WorkflowResult, members: readonly RunMember[]): WorkflowError | undefined {
  const account = describeMembers(members)
  const detail = account.length === 0 ? '' : `\n\n${account}`
  switch (result.stopReason) {
    case 'completed':
      return undefined
    case 'cancelled':
      return new WorkflowError(
        `Hack Dev Code workflow was cancelled${result.error === undefined ? '' : ` (${result.error})`}${detail}`,
        'CANCELLED',
      )
    case 'error':
      return new WorkflowError(
        `Hack Dev Code workflow failed: ${result.error ?? 'unknown error'}${detail}`,
        result.errorCode ?? 'RUN_FAILED',
      )
    /* v8 ignore start -- WorkflowStopReason is closed; a future variant must fail loud here. */
    default:
      return new WorkflowError(
        `Hack Dev Code workflow ended abnormally (${String(result.stopReason satisfies never)})`,
        'RUN_FAILED',
      )
    /* v8 ignore stop */
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a configuration entry can be read with `get()`. */
function readsSetting(value: unknown): value is { get(): unknown } {
  return isRecord(value) && typeof value['get'] === 'function'
}

/**
 * Defensively check the fixed script's terminal value before rendering it.
 * @param value - what the script returned.
 * @returns the report.
 * @throws {WorkflowError} when the value is not a report.
 */
export function readReport(value: unknown): HackDevReport {
  if (!isReport(value)) throw new WorkflowError('Hack Dev Code workflow returned a malformed report', 'RUN_FAILED')
  return value
}

/** Whether a value has the fields every mission report carries. */
function isReport(value: unknown): value is HackDevReport {
  return isRecord(value)
    && (value['status'] === 'complete' || value['status'] === 'needs-attention')
    && Array.isArray(value['tasks'])
    && Array.isArray(value['gates'])
    && Array.isArray(value['needsHuman'])
    && isRecord(value['plan'])
}

/**
 * Check the shape of a roundtable script result.
 * @param value - the script return value.
 * @returns the report.
 * @throws when the script returned something else.
 */
export function readRoundtable(value: unknown): RoundtableReport {
  if (!isRoundtable(value)) throw new WorkflowError('Hack Dev Code roundtable returned a malformed result', 'RUN_FAILED')
  return value
}

/** Whether a value has the fields every roundtable result carries. */
function isRoundtable(value: unknown): value is RoundtableReport {
  return isRecord(value) && value['kind'] === 'roundtable' && typeof value['answer'] === 'string' && Array.isArray(value['board'])
}

const OUTPUT_PROPERTIES = {
  runId: { type: 'string', required: true },
  agentsStarted: { type: 'integer', required: true },
  result: { type: 'json', required: true },
} as const

function presentCall(title: string) {
  return (args: { mission: string }): ToolCallView => ({ card: 'generic', title, rawInput: args.mission })
}

function presentResult(): ToolResultView {
  return { card: 'generic' }
}

/** Register the fixed Hack Dev Code tools and their usage policy. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.systemPrompt.section({
    name: 'policy:hackdev',
    order: ctx.systemPrompt.getSectionOrder('HACKDEV_POLICY'),
    text: `${POLICY}\n${resolved.autonomy === 'full' ? FULL_POLICY : BOUNDED_POLICY}`,
  })
  ctx.systemPrompt.section({
    name: 'environment:host',
    order: ctx.systemPrompt.getSectionOrder('HACKDEV_POLICY'),
    interpolate: false,
    text: HOST_DESCRIPTION,
  })
  if (resolved.customInstructions.length > 0) {
    // Its own name: the person's global instructions from Settings already use policy:custom-instructions.
    ctx.systemPrompt.section({
      name: 'policy:mission-custom-instructions',
      order: ctx.systemPrompt.getSectionOrder('CUSTOM_INSTRUCTIONS'),
      interpolate: false,
      text: renderCustomInstructions(resolved.customInstructions, { heading: 'Mission instructions' }),
    })
  }

  /**
   * This tool's own instructions plus the person's global ones from Settings, read afresh for each mission, exactly
   * as written, for every mission prompt to repeat so builders and gates can check their work against them. Text too
   * long to repeat in every task is pointed at in the system prompt, which every mission agent carries.
   */
  const missionInstructions = (): string => {
    const loop: unknown = ctx.get('agentLoop')
    const instructions = isRecord(loop) && isRecord(loop['config']) ? loop['config']['customInstructions'] : undefined
    const configured: unknown = readsSetting(instructions) ? instructions.get() : ''
    const global = (typeof configured === 'string' ? configured : '').trim()
    const text = [resolved.customInstructions, global].filter(part => part.length > 0).join('\n').slice(0, MAX_CUSTOM_INSTRUCTIONS)
    return text.length <= MAX_INLINE_MISSION_INSTRUCTIONS ? text : LONG_INSTRUCTIONS_POINTER
  }

  // A message from the person that names a mission tool gets a note before it, at the first step of its turn only.
  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || step !== 1 || signal.aborted || delegationDepthOf(agent) > 0) return decision
    const typed = decision.messages.filter(message => message.source.kind === 'user')
    const text = typed.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('\n')
    const note = namedToolNote(text)
    if (note === undefined) return decision
    const at = decision.messages.indexOf(typed[0] as (typeof typed)[number])
    return {
      ...decision,
      messages: [
        ...decision.messages.slice(0, at),
        createUserMessage({ content: [{ type: 'text', text: note }], source: { kind: NAMED_TOOL_SOURCE, form: 'instructions' } }),
        ...decision.messages.slice(at),
      ],
    }
  })

  // Members of this plugin's runs whose role only plans, checks or reports, by run. Their prompts say so, but small
  // models still build the mission from them, so the guard below refuses their edits to the project's files.
  const readOnlyMembers = new Map<string, Set<string>>()
  // Every agent of this plugin's runs by sequence number, by run, so a run that ends early can say what was done.
  const runMembers = new Map<string, Map<number, RunMember>>()
  ctx.on('workflow/agent-start', (info, member) => {
    runMembers.get(info.id)?.set(member.seq, { label: member.label, ...member.phase === undefined ? {} : { phase: member.phase } })
    const members = readOnlyMembers.get(info.id)
    if (members !== undefined && READ_ONLY_ROLE.test(member.label)) members.add(member.childId)
  })
  ctx.on('workflow/agent-end', (info, member) => {
    const started = runMembers.get(info.id)?.get(member.seq)
    if (started !== undefined) started.outcome = member.outcome
  })
  ctx.tools.guard((exec) => {
    const id = exec.agent?.session.id
    if (id === undefined || ![...readOnlyMembers.values()].some(members => members.has(id))) return undefined
    return readOnlyRefusal(exec.name, exec.arguments)
  })

  // The same durable run records the generic workflow tool writes, so the existing
  // workflow-run chat node shows this pipeline's phases and agents live.
  const recorder = createWorkflowRecorder(ctx)

  async function runPipeline(
    exec: { agent?: Agent | undefined; parent?: unknown; signal: AbortSignal },
    script: string,
    meta: typeof HACKDEV_META,
    scriptArgs: Record<string, JsonValue>,
    maxTotalAgents: number,
    read: (value: unknown) => unknown = readReport,
  ): Promise<{ runId: string; agentsStarted: number; result: JsonValue }> {
    const parent = exec.agent
    if (parent === undefined) {
      throw new ToolContextUnavailableError('Hack Dev Code tools require a calling agent (exec.agent was undefined)')
    }
    void requireFreshProvider(ctx, resolved.subagentProvider)
    const run: WorkflowRun = ctx.workflowEngine.start({
      script,
      meta,
      args: scriptArgs,
      subagentProvider: resolved.subagentProvider,
      maxTotalAgents,
      timeoutMs: resolved.maxMinutes * 60_000,
      parent,
      signal: exec.signal,
      // Builder worktrees are created and merged by host code; the script calls these instead of starting agents.
      hostFunctions: worktreeHostFunctions(() => ctx.workingDirectory.ensure(parent, exec.signal)),
    })
    readOnlyMembers.set(run.id, new Set())
    const members = new Map<number, RunMember>()
    runMembers.set(run.id, members)
    const recordsRun = exec.parent === undefined
    // The engine publishes member events after start() returns and this record is active.
    if (recordsRun) recorder.start(parent.session, run)
    const onAbort = (): void => { run.cancel('parent step aborted') }
    exec.signal.addEventListener('abort', onAbort, { once: true })
    if (exec.signal.aborted) run.cancel('parent step aborted')
    let settled: WorkflowResult | undefined
    try {
      settled = await run.result
      const error = stopReasonError(settled, [...members.values()])
      if (error !== undefined) throw error
      const report = read(settled.value)
      return { runId: run.id, agentsStarted: settled.agentsStarted, result: report as JsonValue }
    } finally {
      exec.signal.removeEventListener('abort', onAbort)
      try {
        // Keep member listeners alive through disposal: an engine may synthesize cancelled endings.
        await run.dispose()
        if (recordsRun && settled !== undefined) recorder.finish(run.id, settled.stopReason)
      } finally {
        readOnlyMembers.delete(run.id)
        runMembers.delete(run.id)
        if (recordsRun) recorder.abandon(run.id)
      }
    }
  }

  // Each Agent sees the mission tools only when it is not itself delegated work.
  const missionTools = new AgentToolRegistry()
  const offerMissionTools = (agent: Agent): void => {
    missionTools.set(agent, delegationDepthOf(agent) === 0 ? [...MISSION_TOOL_NAMES] : [])
  }
  ctx.effect(() => missionTools.register(defineTool({
    name: 'hackdev',
    description: MISSION_DESCRIPTION,
    parameters: {
      mission: {
        type: 'string',
        required: true,
        description: 'The complete mission: what to build or change, constraints, stack preferences and acceptance expectations.',
      },
      maxTasks: {
        type: 'number',
        description: 'Optional cap on planned tasks per wave, bounded by the deployment ceiling.',
      },
      maxWaves: {
        type: 'number',
        description: 'Optional cap on build waves (follow-up waves close unmet acceptance criteria), bounded by the deployment ceiling.',
      },
      maxFixRounds: {
        type: 'number',
        description: 'Optional cap on extra review-fix rounds per gate, bounded by the deployment ceiling.',
      },
      ...GATE_PARAMETERS,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: OUTPUT_PROPERTIES },
      render: (_args, value) => [{
        type: 'text',
        text: renderReport(readReport(value.result), resolved.maxResultChars),
      }],
      presentationMeta: (_args, value) => compactReport(readReport(value['result'])),
    },
    async execute(args: MissionArgs, exec) {
      const mission = args.mission.trim()
      if (mission.length === 0) throw new ToolArgsError(['Hack Dev Code mission must be a non-empty string'])
      const maxTasks = resolveCap('maxTasks', args.maxTasks, resolved.maxTasks, 1)
      const maxFixRounds = resolveCap('maxFixRounds', args.maxFixRounds, resolved.maxFixRounds, 0)
      const maxWaves = resolveCap('maxWaves', args.maxWaves, resolved.maxWaves, 1)
      const gateChoice = resolveGateArgs(args)
      return runPipeline(
        exec,
        HACKDEV_SCRIPT,
        HACKDEV_META,
        {
          mission, maxTasks, maxFixRounds, maxWaves, ...gateChoice,
          maxParallel: resolved.maxParallel,
          maxMemoryChars: resolved.maxMemoryChars,
          visionModel: resolved.visionModel,
          maxFactChecks: resolved.maxFactChecks,
          builderIsolation: resolved.builderIsolation,
          autonomy: resolved.autonomy,
          host: HOST_DESCRIPTION,
          customInstructions: missionInstructions(),
          models: resolved.models,
        },
        // Planner retries, splits, fact-checks, integrators and regression passes are inside the budget formula.
        agentBudget(maxTasks, maxFixRounds, true, maxWaves, resolved.builderIsolation === 'worktree'),
      )
    },
    presentCall: presentCall('hackdev'),
    presentResult,
  })), 'tool-hackdev: mission tool')

  ctx.effect(() => missionTools.register(defineTool({
    name: 'hackdev_swarm',
    description: SWARM_DESCRIPTION,
    parameters: {
      mission: {
        type: 'string',
        required: true,
        description: 'The complete mission: what to build or change, constraints, stack preferences and acceptance expectations.',
      },
      maxWorkers: {
        type: 'number',
        description: 'Optional cap on the workers the coordinator may add, bounded by the deployment ceiling.',
      },
      maxRounds: {
        type: 'number',
        description: 'Optional cap on rounds (the first build plus the rounds that wake workers to resolve problems), bounded by the deployment ceiling.',
      },
      review: {
        type: 'boolean',
        description: 'Also run the review gates the merged result needs once the swarm settles (default false); gates and customGates choose them.',
      },
      ...GATE_PARAMETERS,
      notes: {
        type: 'string',
        description: 'Optional instructions from the person posted on the board to every member, such as priorities or things to avoid.',
      },
      coordinatorModel: { type: 'string', description: 'Optional model for the coordinator, when the person names one.' },
      workerModel: { type: 'string', description: 'Optional model for the workers, when the person names one.' },
      verifierModel: { type: 'string', description: 'Optional model for the verifiers, when the person names one.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: OUTPUT_PROPERTIES },
      render: (_args, value) => [{
        type: 'text',
        text: renderReport(readReport(value.result), resolved.maxResultChars),
      }],
      presentationMeta: (_args, value) => compactReport(readReport(value['result'])),
    },
    async execute(args: SwarmArgs, exec) {
      const mission = args.mission.trim()
      if (mission.length === 0) throw new ToolArgsError(['Hack Dev Code swarm mission must be a non-empty string'])
      const maxWorkers = resolveCap('maxWorkers', args.maxWorkers, resolved.maxWorkers, 1)
      const maxRounds = resolveCap('maxRounds', args.maxRounds, resolved.maxSwarmRounds, 1)
      const gateChoice = resolveGateArgs(args)
      // Choosing gates asks for the review even when review was left out.
      const review = args.review === true || gateChoice.gates !== undefined || gateChoice.customGates !== undefined
      const pick = (asked: string | undefined, configured: string): string => (asked ?? '').trim() || configured
      return runPipeline(
        exec,
        HACKDEV_SWARM_SCRIPT,
        HACKDEV_SWARM_META,
        {
          mission, maxWorkers, maxRounds, review, ...gateChoice,
          notes: (args.notes ?? '').trim().slice(0, 2000),
          maxFixRounds: resolved.maxFixRounds,
          maxParallel: resolved.maxParallel,
          maxMemoryChars: resolved.maxMemoryChars,
          visionModel: resolved.visionModel,
          builderIsolation: resolved.builderIsolation,
          autonomy: resolved.autonomy,
          host: HOST_DESCRIPTION,
          customInstructions: missionInstructions(),
          models: {
            planner: pick(args.coordinatorModel, resolved.models.planner),
            builder: pick(args.workerModel, resolved.models.builder),
            verifier: pick(args.verifierModel, resolved.models.verifier),
          },
        },
        swarmBudget(maxWorkers, maxRounds, resolved.builderIsolation === 'worktree', review, resolved.maxFixRounds),
      )
    },
    presentCall: presentCall('hackdev_swarm'),
    presentResult,
  })), 'tool-hackdev: mission tool')

  ctx.effect(() => missionTools.register(defineTool({
    name: 'hackdev_roundtable',
    description: ROUNDTABLE_DESCRIPTION,
    parameters: {
      question: {
        type: 'string',
        required: true,
        description: 'The question, decision or problem, with the context the members need, in the person\'s own words where possible.',
      },
      agents: {
        type: 'number',
        description: 'Members including the captain, from 2 to 16 (default 4: captain, researcher, logician, contrarian). Use 8 to 16 for a hard question.',
      },
      rounds: {
        type: 'number',
        description: 'Discussion rounds, from 1 to 4 (default 3); the captain ends earlier once the members agree.',
      },
      notes: { type: 'string', description: 'Optional instructions from the person for every member, such as what to focus on or avoid.' },
      captainModel: { type: 'string', description: 'Optional model for the captain, when the person names one.' },
      memberModel: { type: 'string', description: 'Optional model for the other members, when the person names one.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: OUTPUT_PROPERTIES },
      render: (_args, value) => [{
        type: 'text',
        text: renderRoundtable(readRoundtable(value.result), resolved.maxResultChars),
      }],
    },
    async execute(args: RoundtableArgs, exec) {
      const question = args.question.trim()
      if (question.length === 0) throw new ToolArgsError(['Hack Dev Code roundtable question must be a non-empty string'])
      const agents = resolveCap('agents', args.agents, 16, 2)
      const rounds = resolveCap('rounds', args.rounds, 4, 1)
      const pick = (asked: string | undefined, configured: string): string => (asked ?? '').trim() || configured
      return runPipeline(
        exec,
        HACKDEV_ROUNDTABLE_SCRIPT,
        HACKDEV_ROUNDTABLE_META,
        {
          question, agents, rounds,
          notes: (args.notes ?? '').trim().slice(0, 2000),
          maxParallel: resolved.maxParallel,
          maxMemoryChars: resolved.maxMemoryChars,
          autonomy: resolved.autonomy,
          host: HOST_DESCRIPTION,
          customInstructions: missionInstructions(),
          models: {
            planner: pick(args.captainModel, resolved.models.planner),
            builder: pick(args.memberModel, resolved.models.builder),
            verifier: resolved.models.verifier,
          },
        },
        roundtableBudget(agents, rounds),
        readRoundtable,
      )
    },
    presentCall: (args: { question: string }): ToolCallView => ({ card: 'generic', title: 'hackdev_roundtable', rawInput: args.question }),
    presentResult,
  })), 'tool-hackdev: mission tool')

  ctx.effect(() => missionTools.register(defineTool({
    name: 'hackdev_review',
    description: REVIEW_DESCRIPTION,
    parameters: {
      mission: {
        type: 'string',
        required: true,
        description: 'One or two sentences on what the software is meant to do, so the gates know what to verify.',
      },
      focus: {
        type: 'string',
        description: 'Optional: the files or changes the gates should concentrate on.',
      },
      maxFixRounds: {
        type: 'number',
        description: 'Optional cap on extra review-fix rounds per gate, bounded by the deployment ceiling.',
      },
      ...GATE_PARAMETERS,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: OUTPUT_PROPERTIES },
      render: (_args, value) => [{
        type: 'text',
        text: renderReport(readReport(value.result), resolved.maxResultChars),
      }],
      presentationMeta: (_args, value) => compactReport(readReport(value['result'])),
    },
    async execute(args: ReviewArgs, exec) {
      const mission = args.mission.trim()
      if (mission.length === 0) throw new ToolArgsError(['Hack Dev Code review mission must be a non-empty string'])
      const maxFixRounds = resolveCap('maxFixRounds', args.maxFixRounds, resolved.maxFixRounds, 0)
      const gateChoice = resolveGateArgs(args, true)
      return runPipeline(
        exec,
        HACKDEV_REVIEW_SCRIPT,
        HACKDEV_REVIEW_META,
        { mission, focus: (args.focus ?? '').trim(), maxFixRounds, ...gateChoice, maxMemoryChars: resolved.maxMemoryChars, visionModel: resolved.visionModel, customInstructions: missionInstructions(), autonomy: resolved.autonomy, host: HOST_DESCRIPTION, models: resolved.models },
        agentBudget(1, maxFixRounds, false),
      )
    },
    presentCall: presentCall('hackdev_review'),
    presentResult,
  })), 'tool-hackdev: mission tool')
  ctx.on('agent/created', ({ agent }) => { offerMissionTools(agent) })
  for (const agent of ctx.agents.list()) offerMissionTools(agent)
  ctx.tools.include(missionTools)
}
