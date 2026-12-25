import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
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

async function noted(kit: string): Promise<unknown> {
  return JSON.parse(await readFile(join(kit, 'bundle.json'), 'utf8'))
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
    const unpacked = await readdir(kitRoot)
    expect(unpacked).toEqual(expect.arrayContaining(['bundle.json', 'cine.py', 'collage.py', 'crisp.npz', 'drawn.py', 'kalam-license.txt', 'kalam.ttf', 'kit.py', 'letters.py', 'library.py', 'moves.npz', 'paint.py', 'people.py', 'places.py', 'run.py']))
    expect(unpacked.filter(file => !/\.(?:py|npz|ttf)$|^(?:bundle\.json|(?:crisp|kalam)-license\.txt)$/u.test(file))).toEqual([])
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

  it.each([
    ['Windows', ['Hack Dev Code', 'resources', 'app.asar', 'dsh', 'node_modules', 'skill']],
    ['macOS', ['Hack Dev Code.app', 'Contents', 'Resources', 'app.asar', 'dsh', 'node_modules', 'skill']],
    ['Linux, unpacked', ['opt', 'Hack Dev Code', 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', 'skill']],
  ])('names the library that came with a packaged app (%s)', async (_layout, parts) => {
    const root = await folder()
    const kit = await folder()
    const packaged = join(root, ...parts, 'assets', 'video-studio')
    const library = join(root, ...parts.slice(0, parts.findIndex(part => part.startsWith('app.asar'))), 'video-library')
    await SkillCinematic.noteBundle(packaged, kit)
    expect(await noted(kit)).toEqual({})
    await mkdir(library, { recursive: true })
    await SkillCinematic.noteBundle(packaged, kit)
    expect(await noted(kit)).toEqual({ library })
    // A checkout or npm install shares the kit folder and must not take the library away from the app.
    await SkillCinematic.noteBundle(assets, kit)
    expect(await noted(kit)).toEqual({ library })
    await rm(library, { recursive: true })
    await SkillCinematic.noteBundle(assets, kit)
    expect(await noted(kit)).toEqual({})
  })

  it('replaces a damaged note', async () => {
    const kit = await folder()
    for (const damaged of ['{"libr', '[]', 'null', '{"library":7}']) {
      await writeFile(join(kit, 'bundle.json'), damaged)
      await SkillCinematic.noteBundle(assets, kit)
      expect(await noted(kit)).toEqual({})
    }
  })

  it('unpacks completely when several sessions load it at once', async () => {
    const kit = await folder()
    await Promise.all(Array.from({ length: 6 }, async () => {
      await SkillCinematic.unpackKit(assets, kit)
      await SkillCinematic.noteBundle(assets, kit)
    }))
    const scripts = (await readdir(assets)).filter(file => /\.(?:py|npz|ttf|txt)$/u.test(file))
    expect((await readdir(kit)).sort()).toEqual([...scripts, 'bundle.json'].sort())
    for (const file of scripts) expect((await readFile(join(kit, file))).equals(await readFile(join(assets, file)))).toBe(true)
  })

  it('names the file it cannot write, and leaves nothing half done', async () => {
    const kit = await folder()
    await mkdir(join(kit, 'cine.py'))
    await expect(SkillCinematic.unpackKit(assets, kit)).rejects.toMatchObject({
      name: 'SkillError', code: 'SKILL_READ_FAILED', message: expect.stringContaining('cine.py') as string,
    })
    expect((await readdir(kit)).filter(file => file.endsWith('.part'))).toEqual([])
    await writeFile(join(kit, 'file'), '')
    await expect(SkillCinematic.unpackKit(assets, join(kit, 'file', 'kit'))).rejects.toMatchObject({ code: 'SKILL_READ_FAILED' })
  })

  it('rejects a relative kit folder', async () => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SkillRegistry)
    await expect((async () => { await ctx.plugin(SkillCinematic, { kitRoot: 'kit' }) })()).rejects.toThrow(/absolute/)
  })

  it.skipIf(python === undefined)('finds, lists and fetches scans safely (Python tests)', () => {
    const tests = fileURLToPath(new URL('library_test.py', import.meta.url))
    const run = spawnSync(python ?? '', ['-B', tests], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    expect(run.stderr).toMatch(/Ran 1[0-9] tests[\s\S]*\nOK/u)
    expect(run.status).toBe(0)
  }, 60_000)

  it.skipIf(python === undefined)('lists and prints every example', () => {
    const kit = (...words: string[]) => spawnSync(python ?? '', ['-B', join(assets, 'kit.py'), ...words], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    const listed = kit('example')
    expect(listed.stderr).toBe('')
    const names = [...listed.stdout.matchAll(/^(\w+): \S/gm)].map(match => match[1] ?? '')
    expect(names).toEqual(expect.arrayContaining(['walk', 'talk', 'evening', 'cutouts', 'camera', 'fox', 'reel']))
    for (const name of ['walk', 'cutouts', 'camera', 'reel']) {
      expect(kit('example', name).stdout).toContain(`def ${name}(`)
    }
    expect(kit('guide').stdout).toContain('# Modelling anything')
    expect(kit('guide', 'edit').stdout).toContain('# Editing and finishing')
    expect(kit('guide', 'paint').stdout).toContain('# Pictures and clips')
  }, 60_000)

  it.skipIf(python === undefined)('names only building blocks that exist', async () => {
    const modules = 'cine|world|library|people|places|hair|motion|drawn|collage|letters|sound|edit|model|post|desk|edits'
    const listed = spawnSync(python ?? '', ['-B', join(assets, 'kit.py'), 'help', 'all'], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    expect(listed.status).toBe(0)
    const named = listed.stdout.matchAll(new RegExp(`^(?:${modules})\\.([\\w.]+)`, 'gm'))
    const blocks = new Set([...named].map(match => match[1]))
    const guide = await readFile(join(assets, 'SKILL.md'), 'utf8')
    const calls = guide.matchAll(new RegExp(`\\b(?:${modules})\\.([a-zA-Z_]+)\\(`, 'g'))
    const used = [...calls].map(match => match[1])
    expect(used.length).toBeGreaterThan(10)
    expect(used.filter(block => block !== undefined && !blocks.has(block))).toEqual([])
    const table = [...guide.matchAll(/^\| [A-Z][^|]*\| (.*) \|$/gm)].flatMap(row => [...(row[1] ?? '').matchAll(/`(?:cine\.|world\.|people\.|places\.|motion\.|hair\.|drawn\.|collage\.)?([a-z_]+)/g)])
    expect(table.map(match => match[1]).filter(block => block !== undefined && !blocks.has(block))).toEqual([])
  })
})
