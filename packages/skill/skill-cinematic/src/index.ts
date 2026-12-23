/** The bundled video studio: a skill that films scenes with Blender, scores them and cuts them, and the kit it runs. */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { BUNDLED_SKILL_RANK, SkillError } from '@hackdevcode/dsh-skill'
import { parse as parseYaml } from 'yaml'

const SKILL = 'video-studio'

/** What belongs to the kit: scripts, recorded moves, the lettering and its licence. */
const KIT_FILE = /\.(?:py|npz|ttf|txt)$/u

/** Where the kit is unpacked. */
export interface Config {
  /** Absolute folder that receives the kit's scripts; defaults to `<home>/skill-kits/video-studio`. */
  kitRoot?: string
}

/** Validated configuration. */
export const Config: z<Config> = z.object({
  kitRoot: z.string().min(1).description('Absolute folder that receives the video studio scripts.'),
})

/** Cordis plugin identity. */
export const name = 'skill-cinematic'
/** Registry used by the bundled provider. */
export const inject = ['skills']

/** Split a skill file into its routing description and its instructions. */
function parseSkill(raw: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  const metadata: unknown = parseYaml(frontmatter?.[1] ?? '')
  const description = typeof metadata === 'object' && metadata !== null && 'description' in metadata ? metadata.description : undefined
  if (frontmatter === null || typeof description !== 'string') {
    throw new SkillError('skill-cinematic: SKILL.md has no description', 'SKILL_INVALID_DEFINITION')
  }
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

/** The bytes of a file, or undefined when it does not exist. */
async function readIfThere(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Make `target` hold `wanted`. A matching file stays untouched; a new one appears complete, also while another process
 * writes the same file. Windows refuses to replace a file that a running script or a virus scanner holds open, so that is
 * tried for about two seconds.
 * @throws SkillError when the file cannot be read or written; the old file is then still whole.
 */
async function publish(target: string, wanted: Buffer): Promise<void> {
  const part = `${target}.${randomUUID()}.part`
  try {
    if ((await readIfThere(target))?.equals(wanted) === true) return
    await writeFile(part, wanted)
    for (let tries = 0; ; tries += 1) {
      try {
        await rename(part, target)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!['EACCES', 'EBUSY', 'EPERM'].includes(code)) throw error
        if (tries >= 8) throw error
      }
      await wait(50 * (tries + 1))
    }
  } catch (cause) {
    // The failure below matters more than a temporary file that stays behind.
    await rm(part, { force: true }).catch(() => undefined)
    throw new SkillError(`the video studio could not write ${target}. Check that its folder can be written and that no render is `
      + 'using it, then load the skill again', 'SKILL_READ_FAILED', { cause })
  }
}

/**
 * Put the kit's scripts in a real folder. A packaged app keeps its resources inside one archive, which Python and Blender
 * cannot open. Files that already match stay untouched, and each new one appears complete.
 * @param from - packaged skill folder.
 * @param to - folder that receives the scripts.
 * @throws SkillError when a script cannot be written.
 */
export async function unpackKit(from: string, to: string): Promise<void> {
  try {
    await mkdir(to, { recursive: true })
  } catch (cause) {
    throw new SkillError(`the video studio could not make its folder ${to}`, 'SKILL_READ_FAILED', { cause })
  }
  for (const file of (await readdir(from)).filter(entry => KIT_FILE.test(entry))) {
    await publish(join(to, file), await readFile(join(from, file)))
  }
}

/** The library an earlier start noted, when it is still installed. */
async function notedLibrary(note: string): Promise<string | undefined> {
  let noted: unknown
  try {
    noted = JSON.parse(await readFile(note, 'utf8'))
  } catch (_noUsableNote) {
    // A missing, unreadable or damaged note names no library, and the caller writes a new one.
  }
  const library = typeof noted === 'object' && noted !== null && 'library' in noted ? noted.library : undefined
  return typeof library === 'string' && existsSync(library) ? library : undefined
}

/**
 * Tell the kit where the people and scans are that came with the packaged app. They lie beside its archive as real files,
 * because Blender cannot read inside one. Development checkouts and npm installs have none; they keep the note of an
 * installed app that shares the kit folder, and drop it once that installation is gone.
 * @param from - packaged skill folder.
 * @param to - folder that holds the kit's scripts.
 * @throws SkillError when the note cannot be written.
 */
export async function noteBundle(from: string, to: string): Promise<void> {
  const resources = /^(.*)[\\/]app\.asar(?:\.unpacked)?[\\/]/u.exec(from)?.[1]
  const own = resources === undefined ? undefined : join(resources, 'video-library')
  const note = join(to, 'bundle.json')
  const library = own !== undefined && existsSync(own) ? own : await notedLibrary(note)
  await publish(note, Buffer.from(JSON.stringify(library === undefined ? {} : { library })))
}

/**
 * Register the `video-studio` skill. Loading it unpacks the kit and names its folder.
 * @param ctx - context carrying the skill registry.
 * @param config - optional kit folder.
 * @throws when `kitRoot` is not absolute.
 */
export function apply(ctx: Context, config: Config): void {
  const assets = join(fileURLToPath(new URL('../assets/', import.meta.url)), SKILL)
  const kit = config.kitRoot ?? join(resolveDshHome(), 'skill-kits', SKILL)
  if (!isAbsolute(kit)) throw new SkillError('skill-cinematic: kitRoot must be an absolute folder', 'SKILL_INVALID_DEFINITION')
  const folder = kit.split(sep).join('/')
  const read = async (signal?: AbortSignal): Promise<{ description: string; content: string }> =>
    parseSkill(await readFile(join(assets, 'SKILL.md'), { encoding: 'utf8', signal }))
  ctx.skills.registerProvider(() => ({
    name: 'dsh-cinematic',
    async list(options) {
      const { description } = await read(options.signal)
      return {
        candidates: [{
          name: SKILL, description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'dsh-cinematic', source: 'bundled', rank: BUNDLED_SKILL_RANK,
          resourceBase: { kind: 'directory', path: folder }, locator: join(assets, 'SKILL.md'),
        }],
        complete: true,
      }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const { content } = await read(options.signal)
      await unpackKit(assets, kit)
      await noteBundle(assets, kit)
      return { ...summary, content: `${content}\n\n\`KIT\` is \`${folder}\`. Quote it if it holds spaces.` }
    },
  }))
}
