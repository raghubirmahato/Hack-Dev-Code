/**
 * A deterministic risk score for one tool call: `deny` for calls an unattended run must never make (recursive
 * deletion outside the workspace, force pushes, reading credential files, wiping disks), `review` for calls that need a
 * person (pushes, hard resets, recursive deletion inside the workspace, writes outside it, `sudo`), and `allow` for the
 * rest. Shell commands are read as text, so the score is conservative rather than complete.
 * @module @hackdevcode/dsh-risk-guard/risk
 */

import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** What a call may do in an unattended run. */
export type RiskLevel = 'allow' | 'review' | 'deny'

/** The score of one call and why. */
export interface RiskAssessment {
  readonly level: RiskLevel
  /** Why, for the person and the model; empty for `allow`. */
  readonly reason: string
  /** Whether the call can destroy work, so a checkpoint should come first. */
  readonly destructive: boolean
}

/** Tools whose `code` argument is a program that can start commands itself. */
const PROGRAM_TOOLS = new Set(['run_code', 'cua_run_code'])

/** Tools whose `command` argument is a shell command. */
const SHELL_TOOLS = new Set(['bash', 'pwsh', 'shell', 'run_command', 'exec', 'terminal'])
/** Tools that read a file named by `file_path` or `path`. */
const READ_TOOLS = new Set(['read', 'read_file', 'view', 'cat'])
/** Tools that write a file named by `file_path` or `path`. */
const WRITE_TOOLS = new Set(['edit', 'write', 'multi_edit', 'multiedit', 'str_replace_editor', 'write_file', 'edit_file'])

/** File paths that hold credentials. */
/** A path separator on any platform, and a character that is neither a separator nor whitespace. */
const SEP = String.raw`[\\/]`
const NAME = String.raw`[^\\/\s]`
const CREDENTIAL_NAMES = [
  String.raw`\.ssh${SEP}(?:id_${NAME}*|${NAME}*_key)`,
  String.raw`\.aws${SEP}credentials`,
  String.raw`\.netrc`, String.raw`_netrc`, String.raw`\.git-credentials`, String.raw`\.npmrc`, String.raw`\.pypirc`,
  String.raw`\.docker${SEP}config\.json`, String.raw`\.kube${SEP}config`,
  String.raw`credentials\.(?:json|ya?ml)`, String.raw`\.credentials\.ya?ml`,
  String.raw`${NAME}*\.(?:pem|p12|pfx)`,
]
const CREDENTIAL_PATH = new RegExp(String.raw`(?:^|${SEP}|\s|['"])(?:${CREDENTIAL_NAMES.join('|')})(?=$|[\s'"\x60;|&)])`, 'iu')

/** Commands that end processes. */
const STOP_VERB = /\b(?:Stop-Process|taskkill|tskill|pskill|kill|spps)\b|\.Kill\(/iu

/**
 * Windows processes an agent must never end: the UAC prompt (consent), sign-in and session processes, and Defender. A
 * UAC prompt nobody answers is the person's to answer or decline, not something to get out of the way.
 */
const PROTECTED_PROCESS = /\b(?:consent|LogonUI|winlogon|lsass|csrss|smss|wininit|services|MsMpEng|SecurityHealthService)(?:\.exe)?\b/iu

/** Programs in which people keep open work: browsers, office programs, editors, chat, and this app itself. */
const PERSONAL_PROGRAM = new RegExp(String.raw`(?:^|[\s'",=(/\\*])(?:${[
  'chrome', 'google-chrome', 'chromium', 'msedge', 'microsoft-edge', 'firefox', 'brave', 'opera', 'vivaldi', 'safari',
  'winword', 'excel', 'powerpnt', 'outlook', 'olk', 'onenote', 'soffice', 'libreoffice', 'acrobat', 'acrord32',
  'devenv', 'idea64', 'pycharm64', 'notepad\\+\\+', 'photoshop', 'illustrator', 'afterfx', 'figma', 'obsidian',
  'slack', 'discord', 'teams', 'ms-teams', 'zoom', 'telegram', 'whatsapp', 'thunderbird', 'explorer', 'windowsterminal',
  'hack dev code',
].join('|')})(?:\.exe)?\*?(?=$|[\s'",;|&)*])`, 'iu')

/** The same for programs named like everyday words: only where a process name stands. */
const PERSONAL_WORD = /(?:-Name|\/IM|Get-Process|gps|pkill|killall)\s+(?:-\S+\s+)*['"]?(?:code|cursor|signal|resolve)(?:\.exe)?\b/iu

/** Ways of ending a process at once, without giving it a chance to save. */
const FORCED_STOP = new RegExp([
  String.raw`\b(?:Stop-Process|spps|tskill|pskill)\b`,
  String.raw`\.Kill\(`,
  String.raw`\btaskkill\b[^;&|\r\n]*\s/F\b`,
  String.raw`\b(?:pkill|killall|kill)\b[^;&|\r\n]*\s-(?:9|KILL|SIGKILL|s\s+(?:9|KILL|SIGKILL))\b`,
].join('|'), 'iu')

/** The text of a call that can hold commands. */
function commandText(toolName: string, args: Record<string, unknown>): unknown {
  if (SHELL_TOOLS.has(toolName)) return args.command
  return PROGRAM_TOOLS.has(toolName) ? args.code : undefined
}

/**
 * Whether a shell call ends programs of the person at once. Unsaved work in them would be lost, so this holds in every
 * permission preset; closing them gently, so that they can ask to save, stays possible.
 * @param toolName - the tool.
 * @param args - its arguments.
 * @returns true when the call must be refused.
 */
export function endsPersonalPrograms(toolName: string, args: unknown): boolean {
  if (typeof args !== 'object' || args === null) return false
  const command = commandText(toolName, args as Record<string, unknown>)
  if (typeof command !== 'string') return false
  // One statement at a time, pipes included: a browser started elsewhere in a script is not a browser that is ended.
  return command.split(/[;\r\n]|&&|\|\|/u).some(part => FORCED_STOP.test(part) && (PERSONAL_PROGRAM.test(part) || PERSONAL_WORD.test(part)))
}

/** Commands that write or remove registry values. */
const REGISTRY_WRITE = /\b(?:Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|reg(?:\.exe)?\s+(?:add|delete))\b/iu

/** Registry values that control the Windows administrator prompt. */
const UAC_SETTING = /\b(?:EnableLUA|ConsentPromptBehaviorAdmin|ConsentPromptBehaviorUser|PromptOnSecureDesktop)\b/iu

const ALLOW: RiskAssessment = { level: 'allow', reason: '', destructive: false }

/** Whether `target` lies inside `root`. */
function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(root, target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Every path argument of every recursive delete in a shell command, or undefined when there is none.
 * Newlines (LF or CRLF) end a command just like `;`, `&`, `|`, and `)`, and all matching deletes are aggregated so a
 * later outside-workspace delete cannot be hidden behind an earlier inside-workspace one.
 */
function recursiveDeleteTargets(command: string): string[] | undefined {
  const targets: string[] = []
  let found = false
  const rm = /(?:^|[\s;&|(])rm\s+((?:-[A-Za-z-]+\s+)*)(.+?)(?=$|[;&|)\r\n])/gu
  for (const match of command.matchAll(rm)) {
    const flags = match[1] ?? ''
    if (!/-[A-Za-z]*[rR]|--recursive/u.test(flags)) continue
    found = true
    const parsed = (match[2] ?? '').trim().split(/\s+/u).filter(arg => arg !== '' && !arg.startsWith('-'))
    // A recursive delete with no visible target path cannot be proven inside the workspace.
    if (parsed.length === 0) targets.push('*')
    else targets.push(...parsed)
  }
  const remove = /(?:^|[\s;&|(])(?:Remove-Item|rmdir|rd|del)\b(.+?)(?=$|[;&|)\r\n])/giu
  for (const match of command.matchAll(remove)) {
    const rest = match[1] ?? ''
    if (!/-Recurse\b|\/s\b/iu.test(rest)) continue
    found = true
    const parsed = rest.replace(/-(?:Recurse|Force|LiteralPath|Path)\b|\/[sq]\b/giu, ' ').trim().split(/\s+/u)
      .map(arg => arg.replace(/^['"]|['"]$/gu, '')).filter(arg => arg !== '')
    if (parsed.length === 0) targets.push('*')
    else targets.push(...parsed)
  }
  return found ? targets : undefined
}

/**
 * Score one shell command.
 * @param command - the command text.
 * @param cwd - the workspace it runs in.
 * @returns the assessment.
 */
export function assessCommand(command: string, cwd: string): RiskAssessment {
  const text = command.trim()
  if (/\bgit\s+push\b[^;&|]*(?:\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+\S)/u.test(text)) {
    return { level: 'deny', reason: 'a force push rewrites shared history', destructive: true }
  }
  if (CREDENTIAL_PATH.test(text)) {
    return { level: 'deny', reason: 'the command touches a credential file', destructive: false }
  }
  if (/\b(?:mkfs(?:\.\w+)?|diskpart|format\s+[a-z]:)|\bdd\b[^;&|]*\bof=\/dev\//iu.test(text)) {
    return { level: 'deny', reason: 'the command can wipe a disk', destructive: true }
  }
  const targets = recursiveDeleteTargets(text)
  if (targets !== undefined) {
    const outside = targets.length === 0 || targets.some(target => /^(?:~|\$HOME|\$env:USERPROFILE|\*|\/\*?)$/u.test(target)
      // POSIX path rules read a drive or UNC path as a relative name inside the workspace; it is outside.
      || /[$%]/u.test(target) || (sep === '/' && /^(?:[A-Za-z]:|\\\\)/u.test(target)) || !inside(cwd, target.replace(/^~(?=[\\/])/u, homedir())))
    return outside
      ? { level: 'deny', reason: 'a recursive delete reaches outside the workspace', destructive: true }
      : { level: 'review', reason: 'a recursive delete inside the workspace', destructive: true }
  }
  if (/\b(?:shutdown|reboot|halt|Stop-Computer|Restart-Computer)\b/iu.test(text)) {
    return { level: 'deny', reason: 'the command shuts the machine down', destructive: false }
  }
  if (STOP_VERB.test(text) && PROTECTED_PROCESS.test(text)) {
    return { level: 'deny', reason: 'the command stops a Windows security or sign-in process such as the UAC prompt', destructive: true }
  }
  if (UAC_SETTING.test(text) && REGISTRY_WRITE.test(text)) {
    return { level: 'deny', reason: 'the command changes the Windows administrator prompt settings', destructive: true }
  }
  if (/\bgit\s+(?:reset\s+--hard|clean\s+-[A-Za-z]*f|checkout\s+--\s|restore\b|branch\s+-D|push\b)/u.test(text)) {
    return { level: 'review', reason: 'the git command discards or publishes work', destructive: !/\bgit\s+push\b/u.test(text) }
  }
  if (/(?:^|[\s;&|])(?:sudo|su|runas)\s/u.test(text) || /\b(?:npm|pnpm|yarn)\s+publish\b|\bdocker\s+push\b/u.test(text)) {
    return { level: 'review', reason: 'the command acts with raised rights or publishes', destructive: false }
  }
  if (/\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^;&]*\|\s*(?:sh|bash|pwsh|iex|Invoke-Expression)\b/iu.test(text)) {
    return { level: 'review', reason: 'the command runs a script downloaded from the network', destructive: false }
  }
  return ALLOW
}

/**
 * Score one tool call.
 * @param toolName - the tool.
 * @param args - its arguments.
 * @param cwd - the workspace.
 * @returns the assessment.
 */
export function assessCall(toolName: string, args: unknown, cwd: string): RiskAssessment {
  const record = typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {}
  if (SHELL_TOOLS.has(toolName) && typeof record.command === 'string') return assessCommand(record.command, cwd)
  if (PROGRAM_TOOLS.has(toolName) && typeof record.code === 'string') {
    // Program text is no command line, so only what no reading of it could make harmless counts.
    const found = assessCommand(record.code, cwd)
    return found.level === 'deny' || found.destructive ? found : ALLOW
  }
  let path: string | undefined
  if (typeof record.file_path === 'string') path = record.file_path
  else if (typeof record.path === 'string') path = record.path
  if (path === undefined) return ALLOW
  if ((READ_TOOLS.has(toolName) || WRITE_TOOLS.has(toolName)) && CREDENTIAL_PATH.test(path)) {
    return { level: 'deny', reason: 'the call touches a credential file', destructive: false }
  }
  if (WRITE_TOOLS.has(toolName) && !inside(cwd, path)) {
    return { level: 'review', reason: 'the call writes outside the workspace', destructive: false }
  }
  return ALLOW
}
