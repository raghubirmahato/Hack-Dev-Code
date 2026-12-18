/**
 * The plugin catalog derived from one Host inventory snapshot: the eligible
 * bundles, grouped and ordered for the main and More lists, with the row-module
 * index and name lookup the page reads while rendering.
 */

import { DESKTOP_ONLY_BUNDLES, EXTENSION_BUNDLES, HIDDEN_BUNDLES, MORE_BUNDLES } from '@hackdevcode/dsh-official-bundles'
import type { PackageView } from './manager-store.ts'

/** The page's filtered, grouped, and ordered catalog lists plus stable lookups. */
export interface PluginCatalog {
  /** Eligible bundles for the Installed tab. */
  readonly listed: readonly PackageView[]
  /** Eligible bundles by package name for detail and status lookups. */
  readonly byName: ReadonlyMap<string, PackageView>
  /** Eligible profile bundles the Installed list groups under Installed plugins. */
  readonly mine: readonly PackageView[]
  /** Eligible official bundles. */
  readonly official: readonly PackageView[]
  /** Official bundles the main Experimental list shows, in display order. */
  readonly extensions: readonly PackageView[]
  /** Official bundles the More list shows, in display order. */
  readonly more: readonly PackageView[]
  /** Names of official bundles the main Experimental list holds regardless of the More list. */
  readonly pinned: ReadonlySet<string>
  /** Every module name a listed bundle's rows declare, for settings-page claims. */
  readonly rowModules: ReadonlySet<string>
}

/**
 * Whether any plugin row this bundle's patch declares is running.
 * @param pkg - the bundle as the Host reports it.
 * @returns whether at least one declared row runs.
 */
function rowsRunning(pkg: PackageView): boolean {
  return pkg.rows.some(row => row.enabled)
}

/**
 * Whether the main list shows an official optional bundle: any bundle outside `MORE_BUNDLES`, and any held-back one the profile enabled.
 * @param pkg - the official bundle as the Host reports it.
 * @returns whether the main list shows it.
 */
function pinnedToMainList(pkg: PackageView): boolean {
  return !MORE_BUNDLES.includes(pkg.name) || pkg.enabled
}

/**
 * Where an optional bundle sits on both lists: the `EXTENSION_BUNDLES` in their order, then the bundles neither list
 * ranks, then the held-back ones in theirs, so Codex and Claude Code stay last on the More list.
 * @param name - the bundle's package name.
 * @returns the rank; bundles of equal rank keep the order the Host reported.
 */
function optionalBundleRank(name: string): number {
  const ranked = EXTENSION_BUNDLES.indexOf(name)
  if (ranked >= 0) return ranked
  const heldBack = MORE_BUNDLES.indexOf(name)
  return heldBack < 0 ? EXTENSION_BUNDLES.length : EXTENSION_BUNDLES.length + 1 + heldBack
}

/**
 * Order the official optional bundles as both lists show them, so a bundle the profile picks from the More list
 * keeps its place among the neighbours the main list already holds.
 * @param packages - the official bundles the Host offers.
 * @returns the bundles in display order.
 */
function orderOptionalBundles(packages: readonly PackageView[]): PackageView[] {
  return [...packages].sort((a, b) => optionalBundleRank(a.name) - optionalBundleRank(b.name))
}

/**
 * Derive the page's catalog lists and lookups from one Host inventory. The result
 * depends only on its inputs, so filtering, grouping, ordering, and row-module
 * indexing run when the inventory changes rather than on every render.
 * @param packages - the Host's bundle inventory.
 * @param desktop - whether the Desktop renderer shows desktop-only bundles.
 * @returns the eligible catalog lists, group membership, and lookups.
 */
export function deriveCatalog(packages: readonly PackageView[], desktop: boolean): PluginCatalog {
  const listed = packages.filter(pkg => !HIDDEN_BUNDLES.has(pkg.name)
    && (desktop || !DESKTOP_ONLY_BUNDLES.has(pkg.name))
    && (pkg.listedByDefault !== false || pkg.enabled || pkg.installed || rowsRunning(pkg))
    && (pkg.installed || pkg.official || pkg.error !== undefined))
  const official = listed.filter(pkg => pkg.official)
  const ordered = orderOptionalBundles(official)
  const pinned = new Set(official.filter(pinnedToMainList).map(pkg => pkg.name))
  const more = ordered
  return {
    listed,
    byName: new Map(listed.map(pkg => [pkg.name, pkg])),
    mine: listed.filter(pkg => !pkg.official),
    official,
    extensions: ordered.filter(pkg => pinned.has(pkg.name)),
    more,
    pinned,
    rowModules: new Set(listed.flatMap(pkg => pkg.rows.map(row => row.moduleName))),
  }
}
