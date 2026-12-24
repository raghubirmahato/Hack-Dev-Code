/** Bundled Office workflows and filesystem resources for document authoring and operations. */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@hackdevcode/dsh-skill'
import { parse as parseYaml } from 'yaml'

const SKILL_NAMES = ['office'] as const

/**
 * Python source for Office scripts: `'workspace-dependencies'` directs the model to the bundled interpreter and libraries
 * returned by `load_workspace_dependencies`; `'user'` directs it to an existing project or user Python.
 */
export type PythonEnvironment = 'workspace-dependencies' | 'user'

const PYTHON_ENVIRONMENT_SECTIONS: Readonly<Record<PythonEnvironment, string>> = {
  'workspace-dependencies': 'Follow an explicit user or applicable AGENTS.md requirement for a Python environment. Otherwise call `load_workspace_dependencies` and run scripts with its Python executable and bundled libraries. Do not install packages or search for a system Python for the default workflow. If the tool is unavailable, use an already configured environment and report a missing dependency only when it prevents the requested operation.',
  user: 'Follow an explicit user or applicable AGENTS.md requirement for a Python environment. Otherwise use the project\'s or user\'s existing Python, such as `python3` or `python` on PATH. Before the first script, check that this Python can import the libraries the workflow needs. If Python or a library is missing, tell the user which packages to install; do not install packages into a global environment without the user\'s agreement.',
}

/** Office skill resources and Python environment. */
export interface Config {
  /** Absolute assets directory containing the `office` skill folder; defaults to packaged assets. */
  assetRoot?: string
  /** Absolute folder for the Office kit, which Python cannot read inside the packaged app; default `<home>/skill-kits/office`. */
  kitRoot?: string
  /** Python environment named at the end of the `office` skill. @default 'workspace-dependencies' */
  pythonEnvironment?: PythonEnvironment
}

/** Configuration after schema defaults apply. */
export interface ResolvedConfig extends Config {
  /** Python environment named at the end of the `office` skill. */
  pythonEnvironment: PythonEnvironment
}

/** Validated resource configuration. */
export const Config: z<Config, ResolvedConfig> = z.object({
  assetRoot: z.string().min(1),
  kitRoot: z.string().min(1).description('Absolute folder that receives the Office kit.'),
  pythonEnvironment: z.union([z.const('workspace-dependencies'), z.const('user')]).default('workspace-dependencies'),
})

/** Cordis plugin identity. */
export const name = 'skill-office'
/** Registry used by the bundled provider. */
export const inject = ['skills']

function parseSkill(raw: string, path: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`skill-office: ${path} has no YAML frontmatter`)
  const metadata: unknown = parseYaml(frontmatter[1])
  const description = typeof metadata === 'object' && metadata !== null && 'description' in metadata
    ? metadata.description : undefined
  if (typeof description !== 'string' || description.length === 0) throw new Error(`skill-office: ${path} has no description`)
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

/** The script that makes slides, workbooks and letters; the text at its top is its manual. */
const KIT = 'office_kit.py'

/**
 * Put the kit where Python can import it, and describe it.
 * @param from - the packaged kit.
 * @param folder - the folder that receives it; an equal file is left alone, since a script may be importing it.
 * @returns the manual with the folder filled in.
 */
async function unpackKit(from: string, folder: string): Promise<string> {
  const wanted = await readFile(from, 'utf8')
  const target = join(folder, KIT)
  const present = await readFile(target, 'utf8').catch((_notYetThere: unknown) => undefined)
  if (present !== wanted) {
    const part = `${target}.${randomUUID()}.part`
    await mkdir(folder, { recursive: true })
    try {
      await writeFile(part, wanted)
      await rename(part, target)
    } finally {
      await rm(part, { force: true })
    }
  }
  const manual = /^"""([\s\S]*?)"""/u.exec(wanted)?.[1] ?? ''
  return `## The kit\n\n\`\`\`python\n${manual.trim().replace("r'KIT'", `r'${folder}'`)}\n\`\`\``
}

/** Outcome of reading one skill file: parsed metadata, or a failure that may clear on a later read. */
type SkillRead =
  | { readonly kind: 'loaded'; readonly description: string; readonly content: string }
  | { readonly kind: 'failed'; readonly error: unknown; readonly persistent: boolean }

/** Missing paths persist until the file appears; other read errors, such as locks, may clear. */
function persistentReadFailure(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Register the `office` skill whose `office/SKILL.md` the provider reads from `assetRoot` during catalog discovery and
 * loading; each distinct failure is reported once as a warning. A missing or invalid skill file omits the skill from a
 * complete catalog, and its failed load returns `undefined` and invalidates the catalog. Any other read error leaves
 * discovery incomplete, so the registry retries it, and rejects a load.
 * @param ctx - Context carrying the skill registry.
 * @param config - Resolved configuration; `assetRoot` falls back to the packaged assets.
 * @throws When `assetRoot` is not absolute.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  const assetRoot = config.assetRoot ?? fileURLToPath(new URL('../assets/', import.meta.url))
  if (!isAbsolute(assetRoot)) throw new Error('skill-office: assetRoot must be an absolute directory')
  const kitRoot = config.kitRoot ?? join(resolveDshHome(), 'skill-kits', 'office')
  if (!isAbsolute(kitRoot)) throw new Error('skill-office: kitRoot must be an absolute directory')
  const reportedFailures = new Map<string, string>()
  async function readSkill(skillName: string, signal: AbortSignal | undefined): Promise<SkillRead> {
    const path = join(assetRoot, skillName, 'SKILL.md')
    let raw: string
    try {
      raw = await readFile(path, { encoding: 'utf8', signal })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return failed(skillName, error, persistentReadFailure(error))
    }
    let skill: { description: string; content: string }
    try {
      skill = parseSkill(raw, path)
    } catch (error) {
      // Invalid metadata, including YAML errors that carry their own codes, persists until the file changes.
      return failed(skillName, error, true)
    }
    reportedFailures.delete(skillName)
    return { kind: 'loaded', ...skill }
  }
  function failed(skillName: string, error: unknown, persistent: boolean): SkillRead {
    const failure = String(error)
    if (reportedFailures.get(skillName) !== failure) {
      reportedFailures.set(skillName, failure)
      ctx.logger.warn(`skill-office: skill "${skillName}" is unavailable: ${failure}`)
    }
    return { kind: 'failed', error, persistent }
  }
  ctx.skills.registerProvider(control => ({
    name: 'dsh-office',
    async list(options) {
      const reads = await Promise.all(SKILL_NAMES.map(async skillName => ({ skillName, read: await readSkill(skillName, options.signal) })))
      const candidates: SkillCandidate[] = []
      for (const { skillName, read } of reads) {
        if (read.kind === 'failed') continue
        const directory = join(assetRoot, skillName)
        candidates.push({
          name: skillName, description: read.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'dsh-office', source: 'bundled', rank: BUNDLED_SKILL_RANK,
          resourceBase: { kind: 'directory', path: directory.split(sep).join('/') }, locator: join(directory, 'SKILL.md'),
        })
      }
      return { candidates, complete: reads.every(({ read }) => read.kind === 'loaded' || read.persistent) }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const read = await readSkill(candidate.name, options.signal)
      if (read.kind === 'failed') {
        if (!read.persistent) throw read.error
        control.invalidate()
        return undefined
      }
      let kit = ''
      try {
        kit = `\n\n${await unpackKit(join(assetRoot, candidate.name, KIT), kitRoot)}`
      } catch (error) {
        // Without the kit the skill still helps; the model then uses the libraries themselves.
        ctx.logger.warn(`skill-office: the Office kit could not be put into ${kitRoot}`, error)
      }
      const content = `${read.content}${kit}\n\n## Python environment\n\n${PYTHON_ENVIRONMENT_SECTIONS[config.pythonEnvironment]}`
      return { ...summary, content }
    },
  }))
}
