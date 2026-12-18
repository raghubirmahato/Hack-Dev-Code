/**
 * The App Control builder: the brief an agent session gets when it builds, improves or re-checks the tools and skill of
 * one connected app. The agent works through the app's own MCP server (tool group `mcp-<id>`), may run a swarm for a
 * large app, and finishes by saving tested recipes and a guide with `app_control` action `save`.
 * @module @hackdevcode/dsh-mcp-directory/app-builder
 */

import type { AppMode, AppProfile } from './app-probe.ts'
import type { AppRecipes } from './app-recipes.ts'
import { MAX_RECIPES } from './app-recipes.ts'

/** Why a builder runs: a first build, an Update for reported issues, or a check after the app itself was updated. */
export type BuildKind = 'build' | 'improve' | 'update'

/** One problem recorded while agents used an app's tools (a line of `issues.jsonl`). */
export interface AppIssue {
  at: string
  /** `error` when a tool failed, `reported` when an agent reported a problem. */
  kind: string
  tool: string
  args: string
  error: string
  appVersion: string
}

/** What a builder brief is made from. */
export interface BuildBrief {
  kind: BuildKind
  id: string
  title: string
  profile: AppProfile
  /** The app's folder. */
  dir: string
  /** The scratch folder the builder creates files in. */
  sandbox: string
  /** The saved recipes, when an earlier build saved any. */
  recipes?: AppRecipes | undefined
  /** The issues to fix, for `improve`. */
  issues?: readonly AppIssue[] | undefined
  /** The version the recipes were built against, for `update`. */
  previousVersion?: string | undefined
}

const MODE_TEXT: Readonly<Record<AppMode, string>> = {
  cli: 'a command-line program: everything is done through its command line (cli and help tools); it has no windows to drive',
  gui: 'driven through its windows (launch, windows, ui_tree, ui_act, keys, type, screenshot, close)'
    + ' and any automation interface it has (com or dbus); it has no command line',
  hybrid: 'driven through its command line and automation interfaces where they reach, and through its windows for the rest',
}

const EXPLORE: Readonly<Record<AppMode, string>> = {
  cli: 'Read the help of the program and of every subcommand with the help tool, and the manual in info. Try each operation '
    + 'with safe inputs: create small sample input files in the scratch folder and run the command on them. Note the exact '
    + 'arguments that work, the outputs and the error cases.',
  gui: 'Start the app with launch, read its main window with ui_tree, and open each menu, tab and dialog (ui_act expand or '
    + 'invoke) to map what each does and which controls it has. Exercise the main features on sample files in the scratch '
    + 'folder, reading ui_tree again after every change. Use com or dbus for whatever they reach. Close every window you '
    + 'opened, and dialogs without saving changes the person did not ask for.',
  hybrid: 'Cover the command line first: read the help of every subcommand and try each operation on sample files in the '
    + 'scratch folder. Then the automation interface (com or dbus) for what the command line lacks. Then launch the app and '
    + 'map the windows for what only the interface can do: menus, tabs and dialogs through ui_tree and ui_act. Close every '
    + 'window you opened.',
}

const RECIPE_FORMAT = [
  'A recipe is one tested operation, offered to every agent as the tool do_<name>. JSON for each:',
  '{ "name": "export_pdf", "description": "Export a document to PDF. Use when …", "params": [',
  '  { "name": "input", "description": "Path of the document", "type": "string", "required": true },',
  '  { "name": "quiet", "description": "Hide progress", "type": "boolean", "flag": "--quiet" } ],',
  '  "cli": { "args": ["--convert-to", "pdf", "{input}", "{quiet}"] } }',
  'or, for windows and automation, steps that run the server\'s own tools in order:',
  '{ "name": "new_document", "description": "…", "params": [], "steps": [',
  '  { "tool": "launch", "args": {} }, { "tool": "ui_act", "args": { "action": "invoke", "name": "New", "role": "MenuItem" } } ] }',
  '"{param}" placeholders are filled from the call; an argument naming an optional parameter that was not given is left'
    + ' out, and a boolean parameter adds its flag when true. A string that is only "{param}" keeps the value\'s type.',
  `Write one recipe per real task an agent may be asked to do with the app, covering its features (at most ${String(MAX_RECIPES)}),`
    + ' each with a description that says when to use it and what it returns.',
].join('\n')

function issueLines(issues: readonly AppIssue[]): string {
  return issues.slice(-40).map((issue, index) => [
    `${String(index + 1)}. [${issue.kind}] ${issue.tool === '' ? '(no tool)' : issue.tool} at ${issue.at}${issue.appVersion === '' ? '' : ` (app ${issue.appVersion})`}`,
    issue.args === '' || issue.args === '{}' ? '' : `   arguments: ${issue.args}`,
    `   ${issue.error.replace(/\n/gu, '\n   ')}`,
  ].filter(line => line !== '').join('\n')).join('\n')
}

/**
 * The first message of a builder session.
 * @param brief - what the builder works on.
 * @returns the prompt.
 */
export function builderPrompt(brief: BuildBrief): string {
  const { kind, id, title, profile, sandbox } = brief
  const mode = profile.mode ?? 'hybrid'
  const tool = (name: string) => `mcp__${id}__${name}`
  const recipes = brief.recipes?.recipes ?? []
  let task: string
  if (kind === 'build') {
    task = `Build the complete set of tools and the skill for ${title}, so any agent can operate every feature of it on its own.`
  } else if (kind === 'improve') {
    task = `Fix the problems agents hit while using ${title}'s tools, then improve its tools and skill further.`
  } else {
    task = `${title} was updated from version ${brief.previousVersion ?? 'unknown'} to ${profile.app.version ?? 'unknown'}. `
      + 'Check whether its tools and skill still work and fit the new version, and bring them up to date.'
  }
  return [
    `You are the App Control builder for ${title}${profile.app.version === undefined ? '' : ` ${profile.app.version}`}.`,
    task,
    `How it is controlled: ${MODE_TEXT[mode]}. Its MCP server is the tool group mcp-${id}: load that group, then call`
      + ` ${tool('info')} first. Its skill is app-${id}. Settings: app id ${id}, program ${profile.app.executable ?? profile.app.launch.join(' ')}.`,
    recipes.length === 0
      ? 'No recipes are saved yet.'
      : `Saved recipes (${String(recipes.length)}): ${recipes.map(recipe => `do_${recipe.name}`).join(', ')}. ${brief.recipes?.summary ?? ''}`,
    kind === 'improve' && brief.issues !== undefined && brief.issues.length > 0
      ? `Problems recorded while agents used it (newest last):\n${issueLines(brief.issues)}\n\nFor each one find the root cause (a`
        + ' recipe with wrong arguments or steps, a missing recipe, guidance that misled the agent, or a limit of the app itself)'
        + ' and fix it; a limit of the app goes in the guide with the workaround. Then look for anything else to improve:'
        + ' features no recipe covers, unclear descriptions, missing checks of results.'
      : '',
    kind === 'update'
      ? 'Its command line and windows were probed again for the new version. Call every saved do_ tool with safe inputs to'
        + ' see which still work, fix the ones that broke, add recipes for new features and update the guide.'
      : '',
    `How to work:\n1. Explore. ${EXPLORE[mode]}\n2. For a large app (more than about 15 commands, or several windows and`
      + ` dialogs), explore its feature areas in parallel with hackdev_swarm: give each worker one area, the mcp-${id} tools and`
      + ` the recipe format below, and have it write the recipes it tested to ${sandbox}/drafts/<area>.json; then merge them.`
      + '\n3. Write the recipes and the guide.\n4. Save them with app_control action save (app '
      + `${id}, recipes, guide, summary${kind === 'improve' ? ', resolve true' : ''}). Save checks every recipe and reloads the`
      + ' server; fix whatever it reports and save again.\n5. Load the group again and call every do_ tool once with safe inputs.'
      + ' Fix and save again until each one works; say in summary what you could not make work and why.',
    RECIPE_FORMAT,
    'The guide is markdown for other agents: what the app is for, which do_ tool to use for which task, the inputs it takes'
      + ' and the output it gives, how to check a result, pitfalls and limits, and safe practice. It is part of the app\'s skill.',
    mode !== 'cli' && profile.platform === 'linux'
      ? 'On Linux prefer ui_act (invoke, set_value, focus, toggle) over keys and type: on GNOME Wayland those two raise a desktop'
        + ' permission prompt only the person can answer, and the build stalls until they do. Use keys or type only when nothing'
        + ' else reaches the control, and say so in the guide.'
      : '',
    'Rules: create files only in the scratch folder ' + sandbox + '. Do not change the person\'s own documents, settings or'
      + ' accounts, and do not send, publish, buy or delete anything real. Never type a password or a one-time code. Do not'
      + ' close instances of the app the person opened. When a step needs the person, say so in summary and carry on with'
      + ' the rest.',
    'You are done only when app_control save has accepted the recipes and you have tested them; your work is lost otherwise.',
  ].filter(part => part !== '').join('\n\n')
}

/**
 * The reminder a builder gets when its turn ends before it saved.
 * @param id - the app's id.
 * @returns the reminder.
 */
export function builderReminder(id: string): string {
  return `You have not saved the recipes and guide yet. Finish now: call app_control with action save, app ${id}, recipes,`
    + ' guide and summary, fix whatever it reports, and test the do_ tools.'
}
