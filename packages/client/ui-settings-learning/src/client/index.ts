/**
 * Browser plugin registering the Settings **Learning** section (`settings.section`, id `learning`)
 * over the `learning` Host Remote namespace.
 */
import type { Context } from '@hackdevcode/cordis'
import type {} from '@hackdevcode/dsh-api-remotes/client'
import type {} from '@hackdevcode/dsh-client-locale/client'
import type {} from '@hackdevcode/dsh-client-ui-renderer/client'
import type {} from '@hackdevcode/dsh-client-ui-settings/client'
import learningRemote from '@hackdevcode/dsh-client-ui-settings-learning/remote'
import { LearningSettingsController } from './controller.ts'
import { LearningSection } from './LearningSection.tsx'
import { en, type LearningSettingsLocaleKey } from './locales.ts'

export { LearningSettingsController } from './controller.ts'
export type { LearningRemote, LearningSectionInjected, LearningSettingsState } from './controller.ts'
export { LearningSection } from './LearningSection.tsx'
export type { LearningSectionProps } from './LearningSection.tsx'
export type { LearningSettingsLocaleKey } from './locales.ts'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Learning settings page copy. */
    'settings.learning': LearningSettingsLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.learning'

/** Required Client services. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mount the `learning` Remote contribution and register the Settings **Learning** page.
 * @param ctx - Client root Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(learningRemote)
  ctx.effect(() => ctx.locale.register(NS, { en }), 'ui-settings-learning: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.inject(['remote.learning'], (scope) => {
    const controller = new LearningSettingsController(scope.remote.learning)
    scope.effect(() => () => { controller.dispose() }, 'ui-settings-learning: controller lifetime')
    scope.on('connection/reset', () => { void controller.load() })
    scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section',
      id: 'learning',
      order: 45,
      label: () => t('title'),
      locale: NS,
      inject: () => controller.inject(),
    }, LearningSection))
    void controller.load()
  })
}
