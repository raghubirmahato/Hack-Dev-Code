import type { AfterPackContext, BeforePackContext } from 'app-builder-lib'

/** Electron-builder fields asserted by the Desktop release tests. */
export interface DesktopElectronBuilderConfig {
  /** Debian package metadata, recommended packages and maintainer scripts. */
  deb: {
    packageName: string
    recommends: string[]
    /** Path of the script template run after an install. */
    afterInstall: string
    /** Path of the script template run after a removal. */
    afterRemove: string
  }
  readonly appId: string
  readonly copyright: string
  readonly artifactName: string
  readonly protocols: readonly [{ readonly name: 'Hack Dev Code'; readonly schemes: readonly ['dsh'] }]
  readonly directories: {
    readonly output: string
  }
  readonly files: readonly [
    ...string[],
    { readonly from: string, readonly to: 'dsh', readonly filter: readonly ['**/*'] },
    { readonly from: string, readonly to: 'dsh/node_modules', readonly filter: readonly ['**/*'] },
  ]
  readonly extraMetadata: { readonly dshDesktopAppId: string; readonly dshDesktopUpdateChannel: string }
  readonly asarUnpack: readonly string[]
  readonly extraResources: readonly { readonly from: string, readonly to: 'runtime' | 'official-bundles' | 'video-library' | 'icon.png' | 'tray.ico' | 'tray.png' }[]
  readonly mac: {
    readonly extendInfo: {
      readonly CFBundleLocalizations: readonly string[]
      readonly NSMicrophoneUsageDescription: string
    }
    readonly entitlements: string
    readonly entitlementsInherit: string
    readonly identity: string | undefined
    readonly forceCodeSigning: boolean
    readonly notarize: boolean
    readonly signIgnore: readonly string[]
  }
  readonly dmg: {
    readonly format: 'ULMO'
    readonly sign: boolean
    readonly writeUpdateInfo: boolean
  }
  readonly win: {
    readonly forceCodeSigning: boolean
    readonly signtoolOptions: {
      readonly publisherName: string | undefined
      readonly sign: ((configuration: { path: string, hash: string, isNest: boolean }) => Promise<void>) | undefined
      readonly signingHashAlgorithms: readonly string[]
    }
  }
  readonly nsis: {
    readonly uninstallDisplayName: '${productName}'
    readonly include: string
    readonly oneClick: false
    readonly perMachine: false
    readonly allowElevation: false
    readonly allowToChangeInstallationDirectory: false
    readonly installerLanguages: readonly string[]
  }
  readonly beforeBuild: () => Promise<boolean>
  readonly beforePack: (context: BeforePackContext) => Promise<void>
  readonly afterPack: (context: AfterPackContext) => Promise<void>
  readonly afterSign: (context: AfterPackContext) => Promise<void>
  readonly artifactBuildCompleted: (artifact: { readonly file: string }) => Promise<void> | undefined
  readonly publish: readonly [
    | { readonly provider: 'generic', readonly url: string, readonly channel: string }
    | { readonly provider: 'github', readonly owner: string, readonly repo: string, readonly channel: string, readonly releaseType: 'prerelease' | 'release' },
  ] | null
}

/**
 * Create electron-builder configuration from one release environment.
 * @param env - Packaging environment.
 * @param hostPlatform - Build-host platform used when no explicit target is present.
 * @param hostArch - Build-host architecture used when no explicit target is present.
 * @param preparedRuntime - Optional isolated dsh runtime directory; omitted uses target-owned resources.
 * @returns electron-builder configuration.
 */
export function createElectronBuilderConfig(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
  preparedRuntime?: string,
): DesktopElectronBuilderConfig

/**
 * Parse the GitHub repository that hosts update releases.
 * @param value - `owner/repo`, or undefined for none.
 * @returns the repository, or undefined.
 */
export function resolveGitHubUpdateRepository(value: string | undefined): { owner: string, repo: string } | undefined

declare const electronBuilderConfig: DesktopElectronBuilderConfig

export default electronBuilderConfig
