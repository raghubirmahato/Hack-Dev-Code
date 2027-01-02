/** Initial module manifests; owned Client libraries are compiled before shell assembly. */
import * as Cordis from '@hackdevcode/cordis'
import * as Zod from 'zod'
import * as ClientStore from '@hackdevcode/dsh-client-store'
import type { DshClientModuleManifest } from '@hackdevcode/dsh-package-manifest'
import { STATIC_MODULE_MANIFEST_EXPORT, type PlatformModule } from './platform.ts'

/** Read the manifest a `staticLinked` library exports beside its ordinary exports. */
function compiledModule(id: string, namespace: object): DshClientModuleManifest {
  const manifest: unknown = Reflect.get(namespace, STATIC_MODULE_MANIFEST_EXPORT)
  if (typeof manifest !== 'object' || manifest === null
    || !('id' in manifest) || manifest.id !== id
    || !('factory' in manifest) || typeof manifest.factory !== 'function'
    || ('meta' in manifest && manifest.meta !== undefined && typeof manifest.meta !== 'function')) {
    throw new Error(`web boot: ${id} must be built with staticLinked before shell assembly`)
  }
  return manifest as DshClientModuleManifest
}

function platform(id: string, exports: Record<string, unknown>): DshClientModuleManifest {
  return { id, factory: () => exports }
}

/**
 * Supply the shell-linked identities and package-generated manifests through one protocol: Cordis, Zod, and the
 * `staticLinked` client-store. Cordis answers both its published and its upstream module id with one namespace object,
 * so bundles importing either name share one module instance. Every other `PLATFORM_MODULES` entry is answered by a
 * Client row of the composition, and the shell imports no React.
 * @returns Initial module registrations; JavaScript and metadata factories are not evaluated here.
 */
export function getStaticModules(): readonly DshClientModuleManifest[] {
  return Object.values({
    '@hackdevcode/cordis': platform('@hackdevcode/cordis', Cordis),
    'cordis': platform('cordis', Cordis),
    'zod': platform('zod', Zod),
    '@hackdevcode/dsh-client-store': compiledModule('@hackdevcode/dsh-client-store', ClientStore),
  } satisfies Partial<Record<PlatformModule, DshClientModuleManifest>>)
}
