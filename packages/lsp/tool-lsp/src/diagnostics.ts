/**
 * After-edit diagnostics: a `tools/post-execute` listener that asks `ctx.lsp` for each file a successful edit tool
 * changed and appends the problems at or above a minimum severity to that tool's result, so the model sees a type
 * error it just introduced without a separate build. Files no provider handles add nothing.
 */

import { relative, isAbsolute } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-working-directory'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import type { LspDiagnostic, LspDiagnosticSeverity } from '@hackdevcode/dsh-lsp'
import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@hackdevcode/dsh-tools'

/** Severities from most to least serious; a minimum keeps that entry and every one before it. */
export const DIAGNOSTIC_SEVERITIES = ['error', 'warning', 'information', 'hint'] as const satisfies readonly LspDiagnosticSeverity[]

/** Default whole-call budget (ms) for reading diagnostics after one edit, including a cold server start. */
export const DEFAULT_DIAGNOSTICS_TIMEOUT_MS = 20_000

/** Default largest number of diagnostics listed after one edit before an omission line. */
export const DEFAULT_MAX_DIAGNOSTICS = 20

/** Largest number of changed files checked after one edit; a larger patch checks the first ones. */
export const MAX_DIAGNOSTIC_FILES = 10

/** The edit tools whose successful results get diagnostics. */
export const EDIT_TOOL_NAMES: readonly string[] = ['edit', 'write', 'apply_patch', 'str_replace_editor']

/** Resolved settings for the listener. */
export interface DiagnosticsAfterEditOptions {
  /** Least serious severity listed. */
  readonly minSeverity: LspDiagnosticSeverity
  /** Whole-call budget in ms. */
  readonly timeoutMs: number
  /** Largest number of listed diagnostics. */
  readonly maxDiagnostics: number
}

/** One changed file's diagnostics, or why they could not be read. */
export type FileDiagnostics =
  | { readonly path: string; readonly kind: 'diagnostics'; readonly diagnostics: readonly LspDiagnostic[] }
  | { readonly path: string; readonly kind: 'unavailable'; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The files a successful edit tool left on disk, in the order it reports them, without duplicates. `edit` and `write`
 * report one canonical `path`; `apply_patch` reports each completed operation's changes, of which deletions are
 * skipped; `str_replace_editor` names its file in its `path` argument for every command but `view`.
 * @param name - the tool name.
 * @param args - the call's parsed arguments.
 * @param value - the tool's canonical success value.
 * @returns the changed files' paths; empty for other tools or shapes.
 */
export function changedFiles(name: string, args: unknown, value: unknown): string[] {
  const paths: string[] = []
  switch (name) {
    case 'edit':
    case 'write':
      if (isRecord(value) && typeof value.path === 'string') paths.push(value.path)
      break
    case 'apply_patch': {
      const operations = isRecord(value) && Array.isArray(value.operations) ? value.operations : []
      for (const operation of operations) {
        if (!isRecord(operation) || !Array.isArray(operation.changes)) continue
        for (const change of operation.changes) {
          if (isRecord(change) && typeof change.path === 'string' && change.after !== null) paths.push(change.path)
        }
      }
      break
    }
    case 'str_replace_editor':
      if (isRecord(args) && args.command !== 'view' && typeof args.path === 'string') paths.push(args.path)
      break
    default:
      break
  }
  return [...new Set(paths)]
}

/** A path relative to the workspace when it lies inside it, otherwise as given. */
function displayPath(path: string, workspaceRoot: string): string {
  const inside = relative(workspaceRoot, path)
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) ? inside.replaceAll('\\', '/') : path
}

/**
 * Render the diagnostics block appended to an edit result, or nothing when there is nothing to say. Positions are
 * one-based, matching the `lsp` tool's coordinates; messages keep their own line breaks, indented under the entry.
 * @param files - each checked file's outcome.
 * @param workspaceRoot - the session workspace, for shorter paths.
 * @param options - the minimum severity and the listing cap.
 * @returns the block's text, or `undefined` when no file has a listed diagnostic or an unavailable note.
 */
export function formatDiagnostics(
  files: readonly FileDiagnostics[], workspaceRoot: string, options: Pick<DiagnosticsAfterEditOptions, 'minSeverity' | 'maxDiagnostics'>,
): string | undefined {
  const rank = DIAGNOSTIC_SEVERITIES.indexOf(options.minSeverity)
  const entries: string[] = []
  const notes: string[] = []
  let total = 0
  for (const file of files) {
    const shown = displayPath(file.path, workspaceRoot)
    if (file.kind === 'unavailable') {
      notes.push(`Diagnostics for ${shown} are unavailable: ${file.reason}`)
      continue
    }
    for (const diagnostic of file.diagnostics) {
      if (DIAGNOSTIC_SEVERITIES.indexOf(diagnostic.severity) > rank) continue
      total++
      if (entries.length >= options.maxDiagnostics) continue
      const { line, character } = diagnostic.range.start
      const label = [diagnostic.severity, diagnostic.source, diagnostic.code].filter(part => part !== undefined && part !== '').join(' ')
      const message = diagnostic.message.replaceAll(/\r?\n/gu, '\n    ')
      entries.push(`${shown}:${line + 1}:${character + 1} ${label}: ${message}`)
    }
  }
  if (entries.length === 0 && notes.length === 0) return undefined
  const lines: string[] = []
  if (entries.length > 0) {
    lines.push(`Language server diagnostics after this change (${options.minSeverity} and above):`, ...entries)
    if (total > entries.length) lines.push(`... ${total - entries.length} more not shown`)
  }
  lines.push(...notes)
  return lines.join('\n')
}

/** Read a signal's state afresh; a direct read after an earlier check is narrowed to its old value. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/** Why one file's diagnostics could not be read, worded for the model. */
function unavailableReason(error: unknown, budget: AbortSignal, timeoutMs: number): string {
  if (budget.aborted) return `the language server did not answer within ${timeoutMs} ms`
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read each changed file's diagnostics within one shared budget, in order. A provider failure or the budget running
 * out marks that file unavailable instead of failing the edit, which already succeeded; a file no provider handles
 * is left out.
 * @param ctx - the context whose `lsp` service answers.
 * @param paths - the changed files.
 * @param workspaceRoot - the session workspace.
 * @param signal - the call's own cancellation.
 * @param timeoutMs - the shared budget.
 * @returns each answered file's outcome.
 */
export async function collectDiagnostics(
  ctx: Context, paths: readonly string[], workspaceRoot: string, signal: AbortSignal, timeoutMs: number,
): Promise<FileDiagnostics[]> {
  const budget = AbortSignal.timeout(timeoutMs)
  const combined = AbortSignal.any([signal, budget])
  const outcomes: FileDiagnostics[] = []
  for (const path of paths.slice(0, MAX_DIAGNOSTIC_FILES)) {
    if (signal.aborted) break
    if (budget.aborted) {
      outcomes.push({ path, kind: 'unavailable', reason: unavailableReason(undefined, budget, timeoutMs) })
      continue
    }
    try {
      const diagnostics = await ctx.lsp.diagnostics({ filePath: path, workspaceRoot }, combined)
      if (diagnostics !== undefined) outcomes.push({ path, kind: 'diagnostics', diagnostics })
    } catch (error) {
      // The edit already succeeded; a server failure only means the model gets no diagnostics for this file.
      // Re-read the signal after the await: the call itself may have been cancelled meanwhile.
      if (isAborted(signal)) break
      ctx.logger.warn('tool-lsp: diagnostics for %s failed: %s', path, error)
      outcomes.push({ path, kind: 'unavailable', reason: unavailableReason(error, budget, timeoutMs) })
    }
  }
  return outcomes
}

/**
 * Install the after-edit listener. It delegates first so a later listener can still block or replace the result,
 * then appends its block to the accepted content; a replaced value, a block, a failed edit, a program (nested) call,
 * a call without an agent, and a cancelled call are passed through unchanged.
 * @param ctx - the plugin context (`tools`, `lsp`, and `workingDirectory` injected).
 * @param options - the resolved settings.
 */
export function installDiagnosticsAfterEdit(ctx: Context, options: DiagnosticsAfterEditOptions): void {
  ctx.on('tools/post-execute', async (exec: ToolExecution, result: Readonly<ToolExecutionResult>, next): Promise<PostToolDecision> => {
    const downstream = await next()
    if (result.isError || exec.parent !== undefined || exec.agent === undefined) return downstream
    if (!EDIT_TOOL_NAMES.includes(exec.name)) return downstream
    if (downstream.kind === 'block' || downstream.value !== undefined) return downstream
    const paths = changedFiles(exec.name, exec.arguments, result.value)
    if (paths.length === 0) return downstream
    let workspaceRoot: string
    try {
      workspaceRoot = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    } catch (error) {
      // A listener that throws turns the successful edit into a failure; without a workspace there are no diagnostics.
      if (!exec.signal.aborted) ctx.logger.warn('tool-lsp: no workspace for diagnostics after %s: %s', exec.name, error)
      return downstream
    }
    const files = await collectDiagnostics(ctx, paths, workspaceRoot, exec.signal, options.timeoutMs)
    if (exec.signal.aborted) return downstream
    const text = formatDiagnostics(files, workspaceRoot, options)
    if (text === undefined) return downstream
    const content: ContentBlock[] = [...downstream.content ?? result.content, { type: 'text', text }]
    return { ...downstream, content }
  })
}
