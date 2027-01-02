/** Customize section registered into Web Settings: skills, connectors, MCP servers and App Control. */

import type {} from '@hackdevcode/dsh-client-locale/client'
import type { Context as ClientContext } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-api-remotes/client'
import type {} from '@hackdevcode/dsh-client-ui-settings/client'
import type {} from '@hackdevcode/dsh-client-ui-renderer/client'
// Type-only: the Workspace navigation service merge (ctx.uiWorkspace) that opens an app's builder session.
import type {} from '@hackdevcode/dsh-client-ui-workspace/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { CustomizeRemoteError, createAppsController } from './apps-store.ts'
import type { AppOutcome, AppPendingEntry, AppPendingKind, AppsStoreState } from './apps-store.ts'
import { CustomizeSection, type CustomizeSectionInjected } from './CustomizeSection.tsx'
import { en, type CustomizeLocaleKey } from './locales.ts'

export type { AppOutcome, AppPendingEntry, AppPendingKind, AppsStoreState }
export type { CustomizeSectionInjected, CustomizeSectionProps } from './CustomizeSection.tsx'
export type { CustomizeLocaleKey } from './locales.ts'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Customize settings copy. */
    'settings.customize': CustomizeLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.customize'

/** Services required by the Settings registration and generated Remote face. */
export const inject = ['slots', 'locale', 'remote', 'remote:customize']

/** A Remote result, as the generated face returns it. */
type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

/**
 * Unwrap one Remote result, preserving its machine error code when refused.
 * @param result - the result.
 * @returns its value.
 * @throws {CustomizeRemoteError} with the Host's code and reason when the call was refused.
 */
function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new CustomizeRemoteError(result.error.code, result.error.message)
  return result.value
}

/** Contribute the Customize section to Settings. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en }), 'client-ui-customize: dictionaries')

  const t = ctx.locale.bind(NS)
  const remote = ctx.remote.customize
  const revision = createSnapshotStore(0)
  const bump = () => { revision.set(revision.getSnapshot() + 1) }
  ctx.effect(() => {
    const disposers = [ctx.remote.$on('customize/changed', bump), ctx.on('connection/reset', bump)]
    return () => { for (const dispose of disposers) dispose() }
  }, 'client-ui-customize: change announcements')

  const installedApps = async (refresh: boolean) => unwrap(await remote.installedApps(refresh))
  const apps = createAppsController(installedApps)
  ctx.effect(() => () => { apps.dispose() }, 'client-ui-customize: apps store')

  // Opening an app's builder session needs the Workspace navigation, which a Settings-only shell may not mount.
  let openSessionIn: ((sessionId: string) => void) | undefined
  ctx.inject(['uiWorkspace'], (scope) => {
    openSessionIn = (sessionId) => { scope.uiWorkspace.openSession(sessionId as Parameters<typeof scope.uiWorkspace.openSession>[0]) }
    scope.effect(() => () => { openSessionIn = undefined }, 'client-ui-customize: session navigation')
  })

  const face: CustomizeSectionInjected = {
    read: async () => unwrap(await remote.read()),
    setServer: async (id, change) => { unwrap(await remote.setServer(id, change)) },
    saveCustom: async (id, server) => { unwrap(await remote.saveCustom(id, server)) },
    removeCustom: async (id) => { unwrap(await remote.removeCustom(id)) },
    connect: async choice => unwrap(await remote.connect(choice)).authorizeUrl,
    disconnect: async (id) => { unwrap(await remote.disconnect(id)) },
    addSite: async site => unwrap(await remote.addSite(site)).id,
    openSite: async (id) => { unwrap(await remote.openSite(id)) },
    setSite: async (id, change) => { unwrap(await remote.setSite(id, change)) },
    setSiteProfile: async (id, profile) => { unwrap(await remote.setSiteProfile(id, profile)) },
    removeSite: async (id) => { unwrap(await remote.removeSite(id)) },
    installedApps,
    connectApp: async app => unwrap(await remote.connectApp(app)).id,
    setAppBlocked: async (key, blocked) => { unwrap(await remote.setAppBlocked(key, blocked)) },
    refreshApp: async (id, map) => { unwrap(await remote.refreshApp(id, map)) },
    improveApp: async id => unwrap(await remote.improveApp(id)).sessionId,
    openSession: (sessionId) => { openSessionIn?.(sessionId) },
    setApp: async (id, enabled) => { unwrap(await remote.setApp(id, enabled)) },
    removeApp: async (id) => { unwrap(await remote.removeApp(id)) },
    loadInstalledApps: apps.loadInstalled,
    runAppAction: apps.runAction,
    dismissAppOutcome: apps.dismissOutcome,
    retryAppOutcome: apps.retryOutcome,
    installSkill: async (id) => { unwrap(await remote.installSkill(id)) },
    removeSkill: async (id) => { unwrap(await remote.removeSkill(id)) },
    openLink: (url) => { window.open(url, '_blank', 'noopener,noreferrer') },
    hooks: { revision, appsState: apps.state },
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'customize',
    order: 12,
    label: () => t('nav'),
    locale: NS,
    inject: () => face,
  }, CustomizeSection))
}
