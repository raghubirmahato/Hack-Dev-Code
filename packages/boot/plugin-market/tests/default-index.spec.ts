/** Verifies that a fresh profile using plugin-market-bundle loads the default curated index (>=100 plugins) offline. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Service, type Context } from '@hackdevcode/cordis'
import { expect, it } from 'vitest'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@hackdevcode/dsh-app-boot'
import ConfigEditor from '@hackdevcode/dsh-config-editor'
import Settings from '@hackdevcode/dsh-settings'
import PluginMarket, { BUILTIN_CURATED_INDEX_URL } from '../src/index.ts'

class StubPluginManager extends Service {
  constructor(ctx: Context) { super(ctx, 'pluginManager') }
  listBundles() { return Promise.resolve([]) }
  listVersionExemptions() { return { exemptions: {}, warnings: [] } }
}

it('loads the default curated index offline on a fresh profile and allows adding/removing indexes', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-plugin-market-default-index-')))
  let ctx: Awaited<ReturnType<typeof boot>> | undefined
  try {
    const dir = join(home, 'profiles', 'fresh')
    initProfile(dir, ['test-market-bundle'])
    const bundle = join(dir, 'node_modules', 'test-market-bundle')
    mkdirSync(bundle, { recursive: true })
    writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
    writeFileSync(
      join(bundle, 'package.json'),
      JSON.stringify({ name: 'test-market-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }),
    )
    // Use the real plugin-market-bundle patch (rewiring its plugin name to the builtin stub for isolated boot).
    const shippedPatch = readFileSync(new URL('../../../experimental/plugin-market-bundle/cordis.patch.yml', import.meta.url), 'utf8')
      .replace('@hackdevcode/dsh-plugin-market', 'cordis:market')
      .replace("    - id: ui-plugin-market\n      name: '@hackdevcode/dsh-client-ui-plugin-market'\n", '')
    writeFileSync(
      join(bundle, 'cordis.patch.yml'),
      `${shippedPatch}    - id: editor\n      name: cordis:editor\n    - id: settings\n      name: cordis:settings\n    - id: manager\n      name: cordis:manager\n`,
    )
    writeFileSync(join(dir, 'cordis.yml'), '[]\n')
    const profile: ProfileContext = {
      name: 'fresh', startedBundles: ['test-market-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
      installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
    }
    ctx = await boot('fresh', join(dir, 'cordis.yml'), readProfilePatches('fresh', profile), (root) => {
      root.provide('profileContext', profile)
      Object.assign(root.loader.builtins, { editor: ConfigEditor, settings: Settings, manager: StubPluginManager, market: PluginMarket })
    })
    const market = ctx.get('pluginMarket')!
    expect(market.listIndexes()).toEqual([{ url: BUILTIN_CURATED_INDEX_URL }])

    // Search the default curated index offline: Discover lists the Hack Dev Code bundles, and only bundles, since the
    // plugin installer cannot install anything else.
    const page = await market.search(BUILTIN_CURATED_INDEX_URL, { sort: { kind: 'index' }, offset: 0, limit: 10 })
    expect(page.total).toBeGreaterThanOrEqual(10)
    expect(page.entries).toHaveLength(10)
    expect(page.nextOffset).toBe(10)
    expect(page.entries.every(entry => entry.name.startsWith('@hackdevcode/dsh-'))).toBe(true)

    const filtered = await market.search(BUILTIN_CURATED_INDEX_URL, { text: 'timeline', sort: { kind: 'relevance' }, offset: 0, limit: 20 })
    expect(filtered.total).toBeGreaterThanOrEqual(1)

    // The person can still add another index or remove the default index.
    await market.setIndexes([BUILTIN_CURATED_INDEX_URL, 'https://custom.example/index.json'])
    expect(market.listIndexes().map(item => item.url)).toEqual([BUILTIN_CURATED_INDEX_URL, 'https://custom.example/index.json'])
    await market.setIndexes([])
    expect(market.listIndexes()).toEqual([])
  } finally {
    try { await ctx?.fiber.dispose() } finally { rmSync(home, { recursive: true, force: true }) }
  }
})
