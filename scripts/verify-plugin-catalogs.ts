/**
 * Verifies Hack Dev Code's curated plugin catalogs: MCP servers, OAuth connectors, directory skills,
 * and the default plugin-market curated index.
 *
 * Offline by default (fast CI gate): checks schema, required fields, minimum counts, duplicate IDs,
 * valid SPDX / Proprietary licenses, malformed install commands, commit SHA format, and format-1
 * plugin-market index validity. Pass `--network` to also verify remote npm/PyPI/GitHub/OAuth existence.
 *
 * Usage:
 *   npx tsx scripts/verify-plugin-catalogs.ts
 *   npx tsx scripts/verify-plugin-catalogs.ts --network
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseMarketIndex } from '../packages/util/plugin-market-index/src/index.ts'
import {
  CONNECTORS,
  DIRECTORY,
  type CatalogCategory,
  type DirectoryConnector,
  type DirectoryServer,
} from '../packages/mcp/mcp-directory/src/catalog.ts'
import { SKILLS, type DirectorySkill } from '../packages/mcp/mcp-directory/src/skills.ts'
import { BUILTIN_SKILLS } from '../packages/mcp/mcp-directory/src/builtin-skills.ts'
import { BUILTIN_CURATED_INDEX_URL } from '../packages/boot/plugin-market/src/index-url.ts'
import { OPTIONAL_BUNDLES } from '../packages/util/official-bundles/src/bundles.ts'

/** Minimum entry counts required by the catalog policy. */
export const CATALOG_MINIMUMS = {
  servers: 120,
  connectors: 100,
  skills: 100,
  // Only optional bundles the app ships can be switched on from the plugin market; MCP servers and skills have their own
  // pages, and a bundle fetched from a Git folder cannot resolve its workspace dependencies.
  marketPlugins: 5,
} as const

/** Allowed SPDX license identifiers plus Proprietary for hosted commercial services. */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'LGPL-3.0-only',
  'AGPL-3.0-only',
  'CC0-1.0',
  'Unlicense',
  'Proprietary',
])

/** Allowed open-source SPDX licenses for directory skills. */
export const ALLOWED_SKILL_LICENSES: ReadonlySet<string> = new Set([
  'MIT',
  'Apache-2.0',
])

const ALLOWED_CATEGORIES: ReadonlySet<CatalogCategory> = new Set([
  'developer',
  'productivity',
  'communication',
  'finance',
  'analytics',
  'ai-ml',
  'media',
  'security',
  'iot-home',
  'os-tools',
  'data',
  'cloud',
  'search-docs',
])

const ALLOWED_STDIO_COMMANDS: ReadonlySet<string> = new Set(['npx', 'uvx', 'docker'])
const ID_RE = /^[a-z0-9-]{1,32}$/u
const COMMIT_RE = /^[0-9a-f]{40}$/u
const ASCII_RE = /^[\x20-\x7E]+$/u
const NPM_PKG_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9._-]+)?$/iu
const PYPI_PKG_RE = /^[a-z0-9][a-z0-9._-]*(?:@[a-z0-9._-]+)?$/iu

/** Inputs checked by {@link validateCatalogs}. */
export interface CatalogCheckInput {
  readonly servers: readonly DirectoryServer[]
  readonly connectors: readonly DirectoryConnector[]
  readonly skills: readonly DirectorySkill[]
  readonly marketIndexRaw: unknown
  readonly minimums?: Partial<Record<keyof typeof CATALOG_MINIMUMS, number>>
}

/** Result of validating all catalogs offline. */
export interface CatalogCheckResult {
  readonly errors: readonly string[]
  readonly counts: {
    readonly servers: number
    readonly connectors: number
    readonly skills: number
    readonly marketPlugins: number
  }
}

function isHttpsUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const parsed = new URL(value)
  return parsed.protocol === 'https:' && parsed.hostname !== ''
}

/** Extract the npm or PyPI package name from a validated stdio command, if applicable. */
export function extractPackageFromLaunch(launch: DirectoryServer['launch']): { registry: 'npm' | 'pypi'; name: string } | undefined {
  if (launch.transport !== 'stdio') return undefined
  if (launch.command === 'npx') {
    const token = launch.args.find(arg => !arg.startsWith('-'))
    if (token === undefined) return undefined
    const stripped = token.startsWith('@')
      ? token.replace(/^(@[^/]+\/[^@]+)@.+$/u, '$1')
      : token.replace(/@.+$/u, '')
    return { registry: 'npm', name: stripped }
  }
  if (launch.command === 'uvx') {
    const fromIndex = launch.args.indexOf('--from')
    const raw = fromIndex >= 0 ? launch.args[fromIndex + 1] : launch.args.find(arg => !arg.startsWith('-'))
    if (raw === undefined) return undefined
    return { registry: 'pypi', name: raw.replace(/@.+$/u, '') }
  }
  return undefined
}

/**
 * Validate all four catalogs offline for schema, counts, uniqueness, licenses, and install commands.
 * @param input - the four catalog datasets to check.
 * @returns all discovered errors and entry counts.
 */
export function validateCatalogs(input: CatalogCheckInput): CatalogCheckResult {
  const errors: string[] = []
  const mins = { ...CATALOG_MINIMUMS, ...input.minimums }

  // 1. Validate MCP servers (DIRECTORY)
  const serverIds = new Set<string>()
  if (input.servers.length < mins.servers) {
    errors.push(`servers: expected at least ${String(mins.servers)}, found ${String(input.servers.length)}`)
  }
  for (const server of input.servers) {
    const prefix = `server "${server.id}"`
    if (!ID_RE.test(server.id)) errors.push(`${prefix}: invalid id (must match ${ID_RE.source})`)
    if (serverIds.has(server.id)) errors.push(`${prefix}: duplicate server id`)
    serverIds.add(server.id)
    if (server.title.trim() === '' || !ASCII_RE.test(server.title)) errors.push(`${prefix}: missing or non-ASCII title`)
    if (server.description.trim().length <= 10 || !ASCII_RE.test(server.description)) {
      errors.push(`${prefix}: description must be >10 ASCII characters`)
    }
    if (!ALLOWED_CATEGORIES.has(server.category)) errors.push(`${prefix}: unknown category "${server.category}"`)
    if (!isHttpsUrl(server.homepage)) errors.push(`${prefix}: invalid https homepage "${server.homepage}"`)
    if (!isHttpsUrl(server.repository)) errors.push(`${prefix}: invalid https repository "${server.repository}"`)
    if (!ALLOWED_LICENSES.has(server.license)) errors.push(`${prefix}: unknown license "${server.license}"`)
    if (server.launch.transport === 'stdio') {
      if (!ALLOWED_STDIO_COMMANDS.has(server.launch.command)) {
        errors.push(`${prefix}: unsupported stdio command "${server.launch.command}"`)
      }
      if (server.launch.args.length === 0 || server.launch.args.some(arg => arg.trim() === '')) {
        errors.push(`${prefix}: malformed empty stdio args`)
      }
      if (server.launch.command === 'npx') {
        const pkg = extractPackageFromLaunch(server.launch)?.name
        if (pkg === undefined || !NPM_PKG_RE.test(pkg)) errors.push(`${prefix}: malformed npx package in args`)
      } else if (server.launch.command === 'uvx') {
        const pkg = extractPackageFromLaunch(server.launch)?.name
        if (pkg === undefined || !PYPI_PKG_RE.test(pkg)) errors.push(`${prefix}: malformed uvx package in args`)
      }
    } else {
      if (!isHttpsUrl(server.launch.url)) errors.push(`${prefix}: invalid streamable-http URL "${server.launch.url}"`)
    }
  }

  // 2. Validate OAuth connectors (CONNECTORS)
  const connectorIds = new Set<string>()
  const connectorUrls = new Set<string>()
  if (input.connectors.length < mins.connectors) {
    errors.push(`connectors: expected at least ${String(mins.connectors)}, found ${String(input.connectors.length)}`)
  }
  for (const connector of input.connectors) {
    const prefix = `connector "${connector.id}"`
    if (!ID_RE.test(connector.id)) errors.push(`${prefix}: invalid id`)
    if (connectorIds.has(connector.id)) errors.push(`${prefix}: duplicate connector id`)
    connectorIds.add(connector.id)
    const normalizedUrl = connector.url.replace(/\/+$/u, '')
    if (connectorUrls.has(normalizedUrl)) errors.push(`${prefix}: duplicate connector URL "${connector.url}"`)
    connectorUrls.add(normalizedUrl)
    if (connector.title.trim() === '' || !ASCII_RE.test(connector.title)) errors.push(`${prefix}: missing or non-ASCII title`)
    if (connector.description.trim().length <= 10 || !ASCII_RE.test(connector.description)) {
      errors.push(`${prefix}: description must be >10 ASCII characters`)
    }
    if (!ALLOWED_CATEGORIES.has(connector.category)) errors.push(`${prefix}: unknown category "${connector.category}"`)
    if (!isHttpsUrl(connector.homepage)) errors.push(`${prefix}: invalid https homepage "${connector.homepage}"`)
    if (!isHttpsUrl(connector.url)) errors.push(`${prefix}: invalid https MCP URL "${connector.url}"`)
    if (!ALLOWED_LICENSES.has(connector.license)) errors.push(`${prefix}: unknown license "${connector.license}"`)
  }

  // 3. Validate directory skills (SKILLS)
  const builtinNames = new Set(BUILTIN_SKILLS.map(skill => skill.name))
  const skillIds = new Set<string>()
  if (input.skills.length < mins.skills) {
    errors.push(`skills: expected at least ${String(mins.skills)}, found ${String(input.skills.length)}`)
  }
  for (const skill of input.skills) {
    const prefix = `skill "${skill.id}"`
    if (!ID_RE.test(skill.id)) errors.push(`${prefix}: invalid id`)
    if (builtinNames.has(skill.id)) errors.push(`${prefix}: collides with built-in skill name`)
    if (skillIds.has(skill.id)) errors.push(`${prefix}: duplicate skill id`)
    skillIds.add(skill.id)
    if (skill.title.trim() === '' || !ASCII_RE.test(skill.title)) errors.push(`${prefix}: missing or non-ASCII title`)
    if (skill.description.trim().length <= 10 || !ASCII_RE.test(skill.description)) {
      errors.push(`${prefix}: description must be >10 ASCII characters`)
    }
    if (!isHttpsUrl(skill.repository)) errors.push(`${prefix}: invalid repository URL "${skill.repository}"`)
    if (skill.path.trim() === '' || skill.path.includes('..') || skill.path.startsWith('/')) {
      errors.push(`${prefix}: invalid relative skill path "${skill.path}"`)
    }
    if (!COMMIT_RE.test(skill.commit)) errors.push(`${prefix}: commit must be a 40-hex SHA`)
    if (!ALLOWED_SKILL_LICENSES.has(skill.license)) {
      errors.push(`${prefix}: skill license "${skill.license}" must be MIT or Apache-2.0`)
    }
  }

  // 4. Validate default curated plugin-market index
  let marketPlugins = 0
  try {
    const parsed = parseMarketIndex(input.marketIndexRaw, BUILTIN_CURATED_INDEX_URL)
    marketPlugins = parsed.plugins.length
    if (marketPlugins < mins.marketPlugins) {
      errors.push(`plugin-market index: expected at least ${String(mins.marketPlugins)} plugins, found ${String(marketPlugins)}`)
    }
    for (const plugin of parsed.plugins) {
      // The plugin installer accepts only packages that declare a Hack Dev Code bundle: an MCP server or a skill listed
      // here fails with "declares no dsh.bundle". They belong in the MCP directory and the skills directory.
      if (!plugin.name.startsWith('@hackdevcode/dsh-')) {
        errors.push(`plugin-market index: ${plugin.name} is not a Hack Dev Code bundle; list MCP servers and skills in the MCP directory instead`)
      } else if (!(OPTIONAL_BUNDLES as readonly string[]).includes(plugin.name)) {
        // Anything else would be fetched from its Git folder or npm, which fails: the bundles' workspace dependencies
        // resolve only inside the repository, and this fork publishes no packages.
        errors.push(`plugin-market index: ${plugin.name} is not an optional bundle the app ships, so it cannot be installed from the market`)
      }
      // npm replaces a package taken down for security with a "0.0.1-security" placeholder that installs nothing.
      for (const version of plugin.versions) {
        if (/-security$/u.test(version.version)) errors.push(`plugin-market index: ${plugin.name}@${version.version} is an npm security placeholder`)
      }
    }
  } catch (error) {
    errors.push(`plugin-market index invalid: ${error instanceof Error ? error.message : String(error)}`)
  }

  return {
    errors,
    counts: {
      servers: input.servers.length,
      connectors: input.connectors.length,
      skills: input.skills.length,
      marketPlugins,
    },
  }
}

async function fetchOk(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'user-agent': 'hack-dev-code-catalog-verifier/1.0' },
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel()
    return response.ok
  } catch (_network) {
    return false
  }
}

async function verifyNetwork(servers: readonly DirectoryServer[], skills: readonly DirectorySkill[]): Promise<string[]> {
  const errors: string[] = []
  const tasks: (() => Promise<void>)[] = []

  for (const server of servers) {
    const pkg = extractPackageFromLaunch(server.launch)
    if (pkg?.registry === 'npm') {
      tasks.push(async () => {
        const ok = await fetchOk(`https://registry.npmjs.org/${encodeURIComponent(pkg.name)}`)
        if (!ok) errors.push(`network: npm package "${pkg.name}" for server "${server.id}" not found`)
      })
    } else if (pkg?.registry === 'pypi') {
      tasks.push(async () => {
        const ok = await fetchOk(`https://pypi.org/pypi/${encodeURIComponent(pkg.name)}/json`)
        if (!ok) errors.push(`network: PyPI package "${pkg.name}" for server "${server.id}" not found`)
      })
    }
  }

  for (const skill of skills) {
    const repoSlug = skill.repository.replace(/^https:\/\/github\.com\//u, '').replace(/\.git$/u, '')
    tasks.push(async () => {
      const url = `https://raw.githubusercontent.com/${repoSlug}/${skill.commit}/${skill.path}/SKILL.md`
      const ok = await fetchOk(url)
      if (!ok) errors.push(`network: SKILL.md not reachable for skill "${skill.id}" at ${url}`)
    })
  }

  let cursor = 0
  const workers = Array.from({ length: 16 }, async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++]
      if (task !== undefined) await task()
    }
  })
  await Promise.all(workers)
  return errors
}

async function main(): Promise<void> {
  const network = process.argv.includes('--network')
  const indexRaw: unknown = JSON.parse(
    await readFile(new URL('../packages/boot/plugin-market/curated-index.json', import.meta.url), 'utf8'),
  )
  const result = validateCatalogs({
    servers: DIRECTORY,
    connectors: CONNECTORS,
    skills: SKILLS,
    marketIndexRaw: indexRaw,
  })
  const allErrors = [...result.errors]
  if (network && allErrors.length === 0) {
    allErrors.push(...await verifyNetwork(DIRECTORY, SKILLS))
  }
  if (allErrors.length > 0) {
    for (const line of allErrors) console.error(`verify-plugin-catalogs: ${line}`)
    process.exitCode = 1
    return
  }
  const { servers, connectors, skills, marketPlugins } = result.counts
  const mode = network ? 'offline + network' : 'offline'
  console.log(
    `verify-plugin-catalogs (${mode}): OK `
    + `(${String(servers)} servers, ${String(connectors)} connectors, ${String(skills)} skills, ${String(marketPlugins)} market plugins).`,
  )
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main()
}
