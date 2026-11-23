/**
 * Agent-built tools of a connected app. An App Control builder agent explores the app and saves recipes: named,
 * tested operations that the app's server offers as `do_<name>` tools. A recipe either runs the app's command line
 * from an argument template, or runs a short sequence of the server's own tools (launch, ui_act, keys, com, dbus …)
 * with the recipe's parameters filled in. A guide written beside them tells agents how the app is best used.
 * @module @hackdevcode/dsh-mcp-directory/app-recipes
 */

import type { AppMode, AppProfile } from './app-probe.ts'

/** One input of a recipe. */
export interface AppRecipeParam {
  /** snake_case name, used as `{name}` in the template. */
  name: string
  description: string
  type: 'string' | 'number' | 'boolean'
  required?: boolean | undefined
  /** For a boolean: the argument a true value adds, such as `--verbose`. */
  flag?: string | undefined
}

/** One call of the server's own tools inside a step recipe. */
export interface AppRecipeStep {
  tool: string
  /** The tool's arguments; strings may hold `{param}` placeholders, and a string that is only `{param}` keeps its type. */
  args: Record<string, unknown>
}

/** One agent-built operation, offered as the tool `do_<name>`. */
export interface AppRecipe {
  /** snake_case, such as `export_pdf`. */
  name: string
  /** What it does and when to use it. */
  description: string
  params: AppRecipeParam[]
  /** Runs the command line with these arguments; an argument naming an absent optional parameter is left out. */
  cli?: { args: string[]; cli?: string | undefined; stdin?: string | undefined; timeout_ms?: number | undefined } | undefined
  /** Or runs these server tools in order, stopping at the first that fails. */
  steps?: AppRecipeStep[] | undefined
}

/** The saved recipes of one app (`recipes.json`). */
export interface AppRecipes {
  format: 1
  /** When the builder saved them, as ISO time. */
  builtAt: string
  /** The app version they were built and tested against. */
  appVersion: string
  /** How the app is controlled, as the builder found it. */
  mode: AppMode
  /** One paragraph on what the builder covered. */
  summary: string
  recipes: AppRecipe[]
}

/** Most recipes one app may have. */
export const MAX_RECIPES = 60
/** Most steps one step recipe may run. */
export const MAX_RECIPE_STEPS = 20
/** Most characters of an app's guide. */
export const MAX_GUIDE_CHARS = 30_000

const NAME = /^[a-z][a-z0-9_]{1,40}$/u
const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/gu

/**
 * The server tools a step recipe may call: the command line unless the app has none, the window tools only for an
 * app with windows, and COM or D-Bus when the app serves them on this platform.
 * @param mode - how the app is controlled.
 * @param profile - the app's automation interfaces and platform.
 * @returns the tool names.
 */
export function stepTools(mode: AppMode, profile: Pick<AppProfile, 'com' | 'dbus' | 'platform'>): string[] {
  const tools = mode === 'gui' ? [] : ['cli']
  if (mode !== 'cli') tools.push('launch', 'windows', 'ui_tree', 'ui_act', 'keys', 'type', 'screenshot', 'close')
  if (profile.platform === 'win32' && profile.com.length > 0) tools.push('com')
  if (profile.platform !== 'win32' && profile.dbus.length > 0) tools.push('dbus')
  return tools
}

function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map(match => match[1] ?? '')
}

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringsOf)
  return []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Check recipes a builder agent wants to save, and shape them for `recipes.json`.
 * @param raw - the recipes as the agent wrote them.
 * @param mode - how the app is controlled.
 * @param profile - the app's profile (its command lines and automation interfaces).
 * @returns the cleaned recipes and every problem found; nothing is saved while there are problems.
 */
export function validateRecipes(
  raw: unknown,
  mode: AppMode,
  profile: Pick<AppProfile, 'clis' | 'com' | 'dbus' | 'platform'>,
): { recipes: AppRecipe[]; errors: string[] } {
  const errors: string[] = []
  if (!Array.isArray(raw)) return { recipes: [], errors: ['recipes must be an array'] }
  if (raw.length > MAX_RECIPES) errors.push(`at most ${String(MAX_RECIPES)} recipes, got ${String(raw.length)}`)
  const allowed = stepTools(mode, profile)
  const labels = profile.clis.map(cli => cli.label)
  const seen = new Set<string>()
  const recipes: AppRecipe[] = []
  for (const [index, item] of raw.slice(0, MAX_RECIPES).entries()) {
    const at = `recipe ${String(index + 1)}`
    if (!isRecord(item)) { errors.push(`${at} is not an object`); continue }
    const name = typeof item['name'] === 'string' ? item['name'].trim() : ''
    const where = name === '' ? at : `recipe ${name}`
    if (!NAME.test(name)) errors.push(`${where}: name must be snake_case letters, digits and _ (2 to 41 characters)`)
    else if (seen.has(name)) errors.push(`${where}: the name is used twice`)
    seen.add(name)
    const description = typeof item['description'] === 'string' ? item['description'].trim() : ''
    if (description === '') errors.push(`${where}: description is empty`)
    const params: AppRecipeParam[] = []
    const rawParams = item['params'] === undefined ? [] : item['params']
    if (!Array.isArray(rawParams)) errors.push(`${where}: params must be an array`)
    for (const param of Array.isArray(rawParams) ? rawParams.slice(0, 12) : []) {
      if (!isRecord(param) || typeof param['name'] !== 'string' || !NAME.test(param['name'])) {
        errors.push(`${where}: every param needs a snake_case name`)
        continue
      }
      const type = param['type'] === 'number' || param['type'] === 'boolean' ? param['type'] : 'string'
      const flag = typeof param['flag'] === 'string' && param['flag'].trim() !== '' ? param['flag'].trim() : undefined
      if (type === 'boolean' && flag === undefined) errors.push(`${where}: boolean param ${param['name']} needs the flag it adds`)
      params.push({
        name: param['name'],
        description: typeof param['description'] === 'string' ? param['description'].trim().slice(0, 300) : '',
        type,
        ...param['required'] === true ? { required: true } : {},
        ...flag === undefined ? {} : { flag },
      })
    }
    const names = new Set(params.map(param => param.name))
    const cli = isRecord(item['cli']) ? item['cli'] : undefined
    const steps = Array.isArray(item['steps']) ? item['steps'] : undefined
    if ((cli === undefined) === (steps === undefined)) {
      errors.push(`${where}: give exactly one of cli (an argument template) or steps (server tools to run in order)`)
      continue
    }
    const recipe: AppRecipe = { name, description: description.slice(0, 600), params }
    if (cli !== undefined) {
      if (mode === 'gui') errors.push(`${where}: this app has no command line, so the recipe must use steps`)
      const args = Array.isArray(cli['args']) ? cli['args'] : undefined
      if (args === undefined || args.some(arg => typeof arg !== 'string') || args.length > 60) {
        errors.push(`${where}: cli.args must be a list of at most 60 strings`)
        continue
      }
      const label = typeof cli['cli'] === 'string' ? cli['cli'] : undefined
      if (label !== undefined && !labels.includes(label)) errors.push(`${where}: cli ${label} is not one of ${labels.join(', ') || 'its command lines'}`)
      const stdin = typeof cli['stdin'] === 'string' ? cli['stdin'] : undefined
      const timeout = typeof cli['timeout_ms'] === 'number' ? Math.min(Math.max(Math.floor(cli['timeout_ms']), 1000), 1_800_000) : undefined
      for (const used of [...(args as string[]), stdin ?? ''].flatMap(placeholders)) {
        if (!names.has(used)) errors.push(`${where}: {${used}} is not one of its params`)
      }
      recipe.cli = {
        args: args as string[],
        ...label === undefined ? {} : { cli: label },
        ...stdin === undefined ? {} : { stdin },
        ...timeout === undefined ? {} : { timeout_ms: timeout },
      }
    } else if (steps !== undefined) {
      if (steps.length === 0 || steps.length > MAX_RECIPE_STEPS) {
        errors.push(`${where}: steps must hold 1 to ${String(MAX_RECIPE_STEPS)} tool calls`)
        continue
      }
      const kept: AppRecipeStep[] = []
      for (const step of steps) {
        if (!isRecord(step) || typeof step['tool'] !== 'string') { errors.push(`${where}: every step needs a tool`); continue }
        if (!allowed.includes(step['tool'])) {
          errors.push(`${where}: step tool ${step['tool']} is not available for this app (use ${allowed.join(', ')})`)
          continue
        }
        const args = isRecord(step['args']) ? step['args'] : {}
        for (const used of stringsOf(args).flatMap(placeholders)) {
          if (!names.has(used)) errors.push(`${where}: {${used}} is not one of its params`)
        }
        kept.push({ tool: step['tool'], args })
      }
      recipe.steps = kept
    }
    recipes.push(recipe)
  }
  return { recipes, errors }
}

/**
 * One line per recipe for a skill or a prompt.
 * @param recipes - the saved recipes.
 * @param tool - how a tool is named to the reader, such as `mcp__app__do_export`.
 * @returns the lines.
 */
export function recipeLines(recipes: readonly AppRecipe[], tool: (name: string) => string): string[] {
  return recipes.map((recipe) => {
    const params = recipe.params.map(param => `${param.name}${param.required === true ? '' : '?'}`).join(', ')
    return `- ${tool(`do_${recipe.name}`)}(${params}): ${recipe.description}`
  })
}
