import type { ModuleJob, ModuleLoaderV2 } from '@hackdevcode/cordis-plugin-loader'

/**
 * A Node module loader that answers the Loader's imports from a fixed table, so a test boots a real
 * `cordis.yml` composition against modules it has already imported. The Loader only calls `import`;
 * the other operations refuse, so a composition that needs them fails loudly instead of resolving
 * from disk.
 * @param modules - the modules by package name, as the configuration names them.
 * @returns a loader to assign to `ctx.loader.internal`.
 */
export function moduleTableLoader(modules: ReadonlyMap<string, unknown>): ModuleLoaderV2 {
  const refuse = (operation: string): never => {
    throw new Error(`the test module loader does not ${operation}`)
  }
  const jobs = new Map<string, Record<string, ModuleJob>>()
  const loadCache: ModuleLoaderV2['loadCache'] = Object.assign(new Map<string, Record<string, ModuleJob>>(), {
    get: (url: string, type = 'javascript'): ModuleJob | undefined => jobs.get(url)?.[type],
    set: (): never => refuse('cache module jobs'),
    has: (url: string, type = 'javascript'): boolean => jobs.get(url)?.[type] !== undefined,
  })
  return {
    version: 'v2',
    loadCache,
    import: (specifier: string): Promise<unknown> => modules.has(specifier)
      ? Promise.resolve(modules.get(specifier))
      : Promise.reject(new Error(`unexpected Loader import: ${specifier}`)),
    register: () => refuse('register hooks'),
    getOrCreateModuleJob: () => Promise.reject(new Error('the test module loader does not create module jobs')),
    resolveSync: () => refuse('resolve modules'),
    load: () => Promise.reject(new Error('the test module loader does not load module sources')),
  }
}
