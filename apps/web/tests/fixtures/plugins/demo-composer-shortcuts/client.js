/** Offers shortcuts or a planning outline according to the current Session's mode. */
window.__ModuleLoader__.load({
  id: '@fixture/composer-shortcuts',
  factory(require) {
    const { createElement } = require('react')
    const locale = 'demo.composerShortcuts'
    const placeholder = 'conversation.input.placeholder'
    const messages = {
      en: {
        commands: 'Browse commands',
        mentions: 'Mention files or sessions',
        plan: 'Plan outline',
        goal: 'Goal',
        constraints: 'Constraints',
        criteria: 'Success criteria',
      },
      zh: {
        commands: '\u6d4f\u89c8\u547d\u4ee4',
        mentions: '\u5f15\u7528\u6587\u4ef6\u6216\u4f1a\u8bdd',
        plan: '\u89c4\u5212\u63d0\u7eb2',
        goal: '\u76ee\u6807',
        constraints: '\u7ea6\u675f',
        criteria: '\u9a8c\u6536\u6807\u51c6',
      },
    }
    const fieldStyle = {
      borderRadius: 'var(--dsw-radius-xs)',
      backgroundColor: 'var(--dsw-alias-bg-module-platform)',
      color: 'var(--dsw-alias-label-secondary)',
      padding: '1px 5px',
      whiteSpace: 'nowrap',
    }
    const headingStyle = {
      ...fieldStyle,
      backgroundColor: 'var(--dsw-alias-state-business-tertiary)',
      color: 'var(--dsw-alias-state-business-primary)',
      fontWeight: 500,
    }
    const keyStyle = {
      ...fieldStyle,
      border: '1px solid var(--dsw-alias-border-l2)',
      font: 'inherit',
    }

    function PlanOutline({ t }) {
      return createElement('span', { 'data-demo-composer-plan': '' },
        createElement('span', { style: headingStyle }, t('plan')), ' ',
        createElement('span', { style: fieldStyle }, t('goal')), ' · ',
        createElement('span', { style: fieldStyle }, t('constraints')), ' · ',
        createElement('span', { style: fieldStyle }, t('criteria')),
      )
    }

    function ShortcutHint({ t, useProjection }) {
      const planning = useProjection('plan', plan => plan !== undefined && (plan.pending ? !plan.active : plan.active))
      if (planning) return createElement(PlanOutline, { t })
      return createElement('span', null,
        createElement('kbd', { style: keyStyle }, '/'), ' ', t('commands'), ' · ',
        createElement('kbd', { style: keyStyle }, '@'), ' ', t('mentions'),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(locale, messages))
        ctx.slots.inject(placeholder, () => ctx.slots.register({
          name: placeholder,
          locale,
          select: () => true,
        }, ShortcutHint))
      },
    }
  },
})
