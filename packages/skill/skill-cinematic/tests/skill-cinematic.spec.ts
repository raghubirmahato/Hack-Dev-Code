import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@hackdevcode/cordis'
import SkillRegistry from '@hackdevcode/dsh-skill'
import * as SkillCinematic from '../src/index.ts'
import { afterEach, describe, expect, it } from 'vitest'

const assets = fileURLToPath(new URL('../assets/video-studio/', import.meta.url))
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean() })

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-studio-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

const python = ['python3', 'python'].find(exe => spawnSync(exe, ['-c', 'print(1)'], { stdio: 'ignore' }).status === 0)

describe('video studio skill', () => {
  it('stays small in the catalog, and unpacks its kit when loaded', async () => {
    const kitRoot = await folder()
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillCinematic, { kitRoot })
    const [listed] = await ctx.skills.list()
    expect(listed?.name).toBe('video-studio')
    expect(listed?.description.length).toBeLessThanOrEqual(260)
    expect(await readdir(kitRoot)).toEqual([])
    const skill = await ctx.skills.get('video-studio')
    expect(skill?.content).toContain(kitRoot.split('\\').join('/'))
    expect(Math.ceil((skill?.content.length ?? 0) / 4)).toBeLessThanOrEqual(3_000)
    expect((await readdir(kitRoot)).sort()).toEqual(['cine.py', 'edit.py', 'examples.py', 'kit.py', 'library.py', 'people.py', 'run.py', 'sound.py', 'world.py'])
    await fiber.dispose()
    expect(await ctx.skills.list()).toEqual([])
  })

  it('repairs a changed script and leaves matching ones alone', async () => {
    const kit = await folder()
    await SkillCinematic.unpackKit(assets, kit)
    const before = (await stat(join(kit, 'cine.py'))).mtimeMs
    await writeFile(join(kit, 'kit.py'), 'broken')
    await SkillCinematic.unpackKit(assets, kit)
    expect(await readFile(join(kit, 'kit.py'), 'utf8')).toBe(await readFile(join(assets, 'kit.py'), 'utf8'))
    expect((await stat(join(kit, 'cine.py'))).mtimeMs).toBe(before)
  })

  it('rejects a relative kit folder', async () => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SkillRegistry)
    await expect((async () => { await ctx.plugin(SkillCinematic, { kitRoot: 'kit' }) })()).rejects.toThrow(/absolute/)
  })

  it.skipIf(python === undefined)('names only building blocks that exist', async () => {
    const listed = spawnSync(python ?? '', [join(assets, 'kit.py'), 'help'], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    expect(listed.status).toBe(0)
    const blocks = new Set([...listed.stdout.matchAll(/^(?:cine|world|library|people|sound|edit)\.([\w.]+)/gm)].map(match => match[1]))
    const guide = await readFile(join(assets, 'SKILL.md'), 'utf8')
    const used = [...guide.matchAll(/\b(?:cine|world|library|people|sound|edit)\.([a-zA-Z_]+)\(/g)].map(match => match[1])
    expect(used.length).toBeGreaterThan(10)
    expect(used.filter(block => block !== undefined && !blocks.has(block))).toEqual([])
    const table = [...guide.matchAll(/^\| [A-Z][^|]*\| (.*) \|$/gm)].flatMap(row => [...(row[1] ?? '').matchAll(/`(?:cine\.|world\.|people\.)?([a-z_]+)/g)])
    expect(table.map(match => match[1]).filter(block => block !== undefined && !blocks.has(block))).toEqual([])
  })
})
