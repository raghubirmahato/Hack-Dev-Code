/** Tests for scripts/verify-plugin-catalogs.ts and the shipped curated catalog counts/schemas. */
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { CONNECTORS, DIRECTORY } from '../packages/mcp/mcp-directory/src/catalog.ts'
import { SKILLS } from '../packages/mcp/mcp-directory/src/skills.ts'
import { CATALOG_MINIMUMS, validateCatalogs } from './verify-plugin-catalogs.ts'

async function readCuratedIndex(): Promise<unknown> {
  return JSON.parse(await readFile(new URL('../packages/boot/plugin-market/curated-index.json', import.meta.url), 'utf8'))
}

describe('verify-plugin-catalogs', () => {
  it('passes on the shipped catalogs and satisfies their minimums', async () => {
    const result = validateCatalogs({
      servers: DIRECTORY,
      connectors: CONNECTORS,
      skills: SKILLS,
      marketIndexRaw: await readCuratedIndex(),
    })
    expect(result.errors).toEqual([])
    expect(result.counts.servers).toBeGreaterThanOrEqual(CATALOG_MINIMUMS.servers)
    expect(result.counts.connectors).toBeGreaterThanOrEqual(CATALOG_MINIMUMS.connectors)
    expect(result.counts.skills).toBeGreaterThanOrEqual(CATALOG_MINIMUMS.skills)
    expect(result.counts.marketPlugins).toBeGreaterThanOrEqual(CATALOG_MINIMUMS.marketPlugins)
  })

  it('rejects duplicate IDs, unknown licenses, malformed commands, and invalid commits', async () => {
    const firstServer = DIRECTORY[0]!
    const firstConnector = CONNECTORS[0]!
    const firstSkill = SKILLS[0]!
    const result = validateCatalogs({
      servers: [
        firstServer,
        { ...firstServer, license: 'WTFPL-UNKNOWN', launch: { transport: 'stdio', command: 'bash', args: [] } },
      ],
      connectors: [
        firstConnector,
        { ...firstConnector, license: 'Mystery-1.0' },
      ],
      skills: [
        firstSkill,
        { ...firstSkill, commit: 'not-a-sha', license: 'Proprietary' },
      ],
      marketIndexRaw: { format: 2, title: 'Bad', plugins: [] },
      minimums: { servers: 1, connectors: 1, skills: 1, marketPlugins: 1 },
    })
    expect(result.errors.some(err => err.includes('duplicate server id'))).toBe(true)
    expect(result.errors.some(err => err.includes('unknown license "WTFPL-UNKNOWN"'))).toBe(true)
    expect(result.errors.some(err => err.includes('unsupported stdio command "bash"'))).toBe(true)
    expect(result.errors.some(err => err.includes('duplicate connector id'))).toBe(true)
    expect(result.errors.some(err => err.includes('commit must be a 40-hex SHA'))).toBe(true)
    expect(result.errors.some(err => err.includes('must be MIT or Apache-2.0'))).toBe(true)
    expect(result.errors.some(err => err.includes('plugin-market index invalid'))).toBe(true)
  })

  it('refuses plugin-market entries the plugin installer cannot install', async () => {
    const index = JSON.parse(await readFile(new URL('../packages/boot/plugin-market/curated-index.json', import.meta.url), 'utf8')) as {
      plugins: Array<{ name: string; versions: Array<{ version: string }> }>
    }
    const bundle = index.plugins[0]!
    const result = validateCatalogs({
      servers: DIRECTORY, connectors: CONNECTORS, skills: SKILLS,
      marketIndexRaw: { ...index, plugins: [
        bundle,
        { ...bundle, name: 'mcp-server-fetch', versions: [{ ...bundle.versions[0]!, version: '0.0.1-security' }] },
      ] },
      minimums: { servers: 1, connectors: 1, skills: 1, marketPlugins: 1 },
    })
    expect(result.errors.some(err => err.includes('mcp-server-fetch is not a Hack Dev Code bundle'))).toBe(true)
    expect(result.errors.some(err => err.includes('mcp-server-fetch@0.0.1-security is an npm security placeholder'))).toBe(true)
    const retired = validateCatalogs({
      servers: DIRECTORY, connectors: CONNECTORS, skills: SKILLS,
      marketIndexRaw: { ...index, plugins: [bundle, { ...bundle, name: '@hackdevcode/dsh-experimental-ralph-bundle' }] },
      minimums: { servers: 1, connectors: 1, skills: 1, marketPlugins: 1 },
    })
    expect(retired.errors.some(err => err.includes('dsh-experimental-ralph-bundle is not an optional bundle the app ships'))).toBe(true)
  })
})
