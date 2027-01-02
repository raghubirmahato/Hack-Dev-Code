/**
 * Models settings and product-onboarding plugin, browser half. It registers
 * the Models page plus the ordered preview-notice and official-DeepSeek
 * onboarding dialogs, whose UI shares this package's modal wrapper. The Host
 * settings and credential contracts stay behind their existing wire APIs.
 * Export discipline:
 * packages/client/AGENTS.md.
 */
import type {} from '@hackdevcode/dsh-client-product-analytics/client'
import type { Context as ClientContext } from '@hackdevcode/cordis'
import type { SyncedConfig } from '@hackdevcode/dsh-client-config/types'
import type { ObservableSnapshot } from '@hackdevcode/dsh-client-store'
// Type-only: pulls the shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@hackdevcode/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@hackdevcode/dsh-client-locale/client'
import type {} from '@hackdevcode/dsh-client-ui-renderer/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face
// (settings/credentials invalidations ride the allowlist) into this program.
import type {} from '@hackdevcode/dsh-api-remotes/client'
import { auxiliaryActions } from './AuxiliaryModels.tsx'
import { registerPluginModels } from './PluginModels.tsx'
import { ModelsSection } from './ModelsSection.tsx'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { DeepSeekOnboardingDialog } from './DeepSeekOnboardingDialog.tsx'
import type { DeepSeekOnboardingInjected } from './DeepSeekOnboardingDialog.tsx'
import { WelcomeNotice } from './WelcomeNotice.tsx'
import type { WelcomeNoticeInjected } from './WelcomeNotice.tsx'
import { WelcomeNoticeStore } from './welcome-store.ts'
import { ModelsSettingsStore } from './store.ts'
import { ImageDescriberRow } from './ImageDescriberRow.tsx'
import { TokenUsageRow } from './TokenUsageRow.tsx'
import type { TokenUsageFace } from './TokenUsageRow.tsx'
import { IMAGE_DESCRIBER_NS, ImageDescriberController, type ImageDescriberSettings } from './image-describer-controller.ts'
import { createModelsOperations } from './operations.ts'
import { createSettingsSchemaOperations } from './schema-operations.ts'
import { en, type ModelsKey } from './locales.ts'
import { WELCOME_NOTICE_SETTINGS_NAMESPACE } from '../onboarding-copy.ts'
import type { ModelsConfig } from '../types.ts'

export type { ModelsSectionInjected, ModelsSectionProps } from './ModelsSection.tsx'
export type { ModelsFooterOwnerProps, ProviderCardExtrasOwnerProps } from './slot-contract.ts'
export type { ModelsKey } from './locales.ts'
export type { ImageDescriberRowProps } from './ImageDescriberRow.tsx'
export type { TokenUsageFace, TokenUsageRowProps } from './TokenUsageRow.tsx'
export type {
  ImageDescriberFace, ImageDescriberOption, ImageDescriberSettings, ImageDescriberState,
} from './image-describer-controller.ts'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The Models page + product-onboarding copy. */
    'settings.models': ModelsKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.models'

/** Credential-onboarding choice while the Host sends none; the Host schema default. */
const ABSENT_CREDENTIAL_ONBOARDING = true

export type {
  ModelsSettingsState, ProviderDirectoryEntry, ProviderRow,
} from './store.ts'
export type { ModelDiscoveryOutcome, ModelsOperations, SettingsWriteOutcome } from './operations.ts'

/**
 * Refetch the page snapshot only after its first load: an unopened Models
 * page must not fetch on background invalidations.
 * @param controller - the page store.
 */
export function refreshIfLoaded(controller: ModelsSettingsStore): void {
  if (controller.store.getSnapshot().status === 'idle') return
  void controller.load()
}

/**
 * Required services (cordis fiber inject). The target slot is declared by
 * ui-settings' apply, whose activation order relative to this one is NOT
 * constrained; registration depends on each slot through `slots.inject()`.
 */
export const inject = [
  'slots', 'locale', 'remote', 'remote:credentials', 'remote:llm', 'remote:settings', 'remote:models',
  'configForms', 'settingsSchema',
]

/**
 * Register the Models section once the `settings.section` declaration is on
 * the ledger, wire its store to the connection, and keep it fresh on every
 * pushed invalidation (settings, credentials, or provider topology).
 * @param ctx - client root context.
 * @param config - Host-synced credential-onboarding choice, followed live until the official-DeepSeek step mounts.
 */
export function apply(ctx: ClientContext, config: SyncedConfig<ModelsConfig>): void {
  const nativeShell = 'dshDesktop' in globalThis
  // Whether the official-DeepSeek step opens on its own; the native shell owns its own onboarding.
  const automatic: ObservableSnapshot<boolean> = {
    getSnapshot: () => !nativeShell && (config.credentialOnboarding.get() ?? ABSENT_CREDENTIAL_ONBOARDING),
    subscribe: listener => config.credentialOnboarding.subscribe(listener),
  }
  ctx.effect(() => ctx.locale.register(NS, { en }), 'ui-settings-models: copy dictionaries')

  const schema = createSettingsSchemaOperations(ctx.settingsSchema)
  // Bound once here, where the Remote namespaces are declared in this plugin's
  // own `inject`; the cards receive callbacks and never a context.
  const operations = createModelsOperations(ctx)
  const controller = new ModelsSettingsStore(ctx, schema, ctx.configForms.describe())
  // Registration-time text (the nav label thunk) and the inject faces share
  // one bound translate; copy freshness rides the locale revision.
  const t = ctx.locale.bind(NS) as ModelsSectionInjected['t']
  const injected = (): ModelsSectionInjected => ({
    controller,
    hooks: { snapshot: controller.store },
    operations,
    schema,
    t,
  })
  ctx.inject(['modelDirectories'], (child) => {
    const settings = child.configForms.describe()
    const catalog = child.modelDirectories.catalogState
    registerPluginModels(child, {
      ...auxiliaryActions(controller, operations),
      t, hooks: { settings, catalog },
      reload: () => controller.reloadAuxiliary(),
    })
  })
  const deepSeekOnboardingInjected = (): DeepSeekOnboardingInjected => ({
    track: (name, attributes) => ctx.get('productAnalytics')?.track(name, attributes),
    controller,
    hooks: { models: controller.store, automatic },
    operations,
    schema,
    t,
  })
  const welcomeController = new WelcomeNoticeStore(ctx.configForms.get<Record<string, unknown>>(WELCOME_NOTICE_SETTINGS_NAMESPACE))
  const welcomeInjected = (): WelcomeNoticeInjected => ({
    controller: welcomeController,
    hooks: { welcome: welcomeController.store },
    t,
  })

  // Pushed invalidations converge every open surface without polling. The
  // configForms injection makes ui-settings activate first, and remote
  // dispatch preserves listener order; its listener therefore starts the
  // mirror refresh before this store joins that refresh. The welcome notice
  // follows its settings scope, so it needs no subscription here.
  ctx.effect(() => {
    const refreshModels = (): void => { refreshIfLoaded(controller) }
    const disposers = [
      ctx.remote.$on('settings/document-updated', () => { refreshModels() }),
      ctx.remote.$on('credentials/record-updated', refreshModels),
      ctx.remote.$on('credentials/reference-updated', refreshModels),
      ctx.remote.$on('llm/adapters-updated', refreshModels),
      ctx.remote.$on('llm/models-updated', refreshModels),
      ctx.remote.$on('auxiliary-model/changed', refreshModels),
      ctx.on('connection/reset', refreshModels),
    ]
    return () => {
      welcomeController.dispose()
      for (const dispose of disposers) dispose()
    }
  }, 'ui-settings-models: pushed invalidations')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'models',
    order: 10,
    label: () => t('nav'),
    inject: injected,
    children: {
      'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
    },
  }, ModelsSection))
  // The image-describer row shows only while the Host serves the vision bridge's settings.
  const describer = new ImageDescriberController(ctx.configForms.get<ImageDescriberSettings>(IMAGE_DESCRIBER_NS), ctx)
  const describerFace = describer.inject()
  ctx.effect(() => {
    const disposers = [
      ctx.remote.$on('llm/adapters-updated', () => { describer.refreshCatalog() }),
      ctx.on('connection/reset', () => { describer.refreshCatalog() }),
    ]
    return () => {
      for (const dispose of disposers) dispose()
      describer.dispose()
    }
  }, 'ui-settings-models: image describer')
  ctx.effect(() => ctx.configForms.whileServed([IMAGE_DESCRIBER_NS], () => ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer',
    id: 'image-describer',
    order: 10,
    locale: NS,
    inject: () => describerFace,
  }, ImageDescriberRow))), 'ui-settings-models: image describer row')
  // Token usage shows only while the Host counts it (the usage-ledger plugin serves `llmUsage`).
  ctx.inject(['remote:llmUsage'], (scope) => {
    const face: TokenUsageFace = {
      loadUsage: async () => {
        const result = await scope.remote.llmUsage.summary()
        if (!result.ok) throw /* plain-error: Client RPC unwrap for UI token usage error display. */ new Error(result.error.message)
        return result.value
      },
    }
    scope.slots.inject('settings.models.footer', () => scope.slots.register({
      name: 'settings.models.footer',
      id: 'token-usage',
      order: 0,
      locale: NS,
      inject: () => face,
    }, TokenUsageRow))
  })
  if (!nativeShell) ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding',
    id: 'welcome-notice',
    order: -100,
    inject: welcomeInjected,
  }, WelcomeNotice))
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding',
    id: 'deepseek-official',
    children: { 'settings.models.sign-in': { kind: 'single', scope: 'root' } },
    order: 0,
    inject: deepSeekOnboardingInjected,
  }, DeepSeekOnboardingDialog))
}
