/** The bundled video studio: a skill that films scenes with Blender, scores them and cuts them, and the kit it runs. */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { resolveDshHome } from '@hackdevcode/dsh-home-paths'
import { BUNDLED_SKILL_RANK } from '@hackdevcode/dsh-skill'
import { parse as parseYaml } from 'yaml'

const SKILL = 'video-studio'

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
  if (frontmatter === null || typeof description !== 'string') throw new Error('skill-cinematic: SKILL.md has no description')
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

/**
 * Put the kit's scripts in a real folder. A packaged app keeps its resources inside one archive, which Python and Blender
 * cannot open. Files that already match stay untouched, and each new one appears complete.
 * @param from - packaged skill folder.
 * @param to - folder that receives the scripts.
 */
export async function unpackKit(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true })
  const existing = new Set(await readdir(to))
  for (const file of (await readdir(from)).filter(entry => entry.endsWith('.py'))) {
    const wanted = await readFile(join(from, file))
    const target = join(to, file)
    if (existing.has(file) && wanted.equals(await readFile(target))) continue
    const part = `${target}.${process.pid}.part`
    await writeFile(part, wanted)
    await rename(part, target)
  }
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
  if (!isAbsolute(kit)) throw new Error('skill-cinematic: kitRoot must be an absolute folder')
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
      return { ...summary, content: `${content}\n\n\`KIT\` is \`${folder}\`. Quote it if it holds spaces.` }
    },
  }))
}
