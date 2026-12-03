/** Additive settings using the shared invitation and component-local display preference. */
window.__ModuleLoader__.load({
  id: '@fixture/remote-connection-extension',
  factory(require) {
    const { createElement: h, useState } = require('react')
    const { Button, Checkbox } = require('@hackdevcode/dsh-client-ui-primitives')
    const stylesheet = `
      .remoteOptions_card {
        display: flex;
        flex-direction: column;
        gap: 16px;
        min-width: 0;
        box-sizing: border-box;
        padding: 16px;
        border: 0.5px solid var(--dsw-alias-settings-card-stroke);
        border-radius: var(--dsw-radius-xl);
        background: var(--dsw-alias-settings-card-fill);
        color: var(--dsw-alias-label-primary);
      }
      .remoteOptions_header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px;
        min-width: 0;
      }
      .remoteOptions_title {
        margin: 0;
        font-size: 14px;
        line-height: 22px;
        font-weight: 500;
      }
      .remoteOptions_option {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .remoteOptions_card .remoteOptions_checkbox {
        align-items: flex-start;
        font-size: 13px;
        line-height: 20px;
      }
      .remoteOptions_checkbox input { margin-top: 2px; }
      .remoteOptions_description {
        margin: 0 0 0 22px;
        color: var(--dsw-alias-label-secondary);
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .remoteOptions_details {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: baseline;
        gap: 8px 16px;
        margin: 0;
        font-size: 13px;
        line-height: 20px;
      }
      .remoteOptions_details dt { color: var(--dsw-alias-label-secondary); }
      .remoteOptions_details dd { min-width: 0; margin: 0; }
      .remoteOptions_details code {
        font-size: 12px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
    `

    function Extension({ t, useRemoteConnection, reload }) {
      const [details, setDetails] = useState(false)
      const { phase, ticket } = useRemoteConnection(state => state)
      const busy = phase === 'loading' || phase === 'creating' || phase === 'cancelling'
      return h('section', { className: 'remoteOptions_card', 'aria-label': t('title') },
        h('header', { className: 'remoteOptions_header' },
          h('h3', { className: 'remoteOptions_title' }, t('title')),
          h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: reload }, t('reload'))),
        h('div', { className: 'remoteOptions_option' },
          h(Checkbox, { className: 'remoteOptions_checkbox', checked: details, onChange: setDetails, label: t('details') }),
          h('p', { className: 'remoteOptions_description' }, t('description'))),
        details ? h('dl', { className: 'remoteOptions_details' },
          h('dt', null, t('phase')),
          h('dd', null, h('span', { role: 'status' }, t(phase))),
          h('dt', null, t('invitationLabel')),
          h('dd', null, h('code', null, h('output', { 'aria-label': t('invitation') }, ticket?.id ?? t('none'))))) : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@fixture/remote-connection-extension'
          style.textContent = stylesheet
          document.head.append(style)
          return () => style.remove()
        })
        ctx.effect(() => ctx.locale.register('fixtureRemoteConnectionExtension', {
          zh: {
            title: '\u8fde\u63a5\u9009\u9879', details: '\u663e\u793a\u9080\u8bf7\u8be6\u60c5', description: '\u5728\u6b64\u6d4f\u89c8\u5668\u67e5\u770b\u5f53\u524d\u9080\u8bf7\u7684\u72b6\u6001\u548c\u7f16\u53f7',
            invitationLabel: '\u9080\u8bf7\u7f16\u53f7', none: '\u6682\u65e0\u9080\u8bf7',
            invitation: '\u9644\u52a0\u9009\u9879\u4e2d\u7684\u9080\u8bf7\u7f16\u53f7', phase: '\u9080\u8bf7\u72b6\u6001', reload: '\u5237\u65b0\u8fde\u63a5\u72b6\u6001',
            loading: '\u6b63\u5728\u8bfb\u53d6', ready: '\u5c1a\u672a\u521b\u5efa', creating: '\u6b63\u5728\u521b\u5efa', pending: '\u7b49\u5f85\u626b\u7801', cancelling: '\u6b63\u5728\u53d6\u6d88',
            used: '\u5df2\u4f7f\u7528', expired: '\u5df2\u8fc7\u671f', cancelled: '\u5df2\u53d6\u6d88', replaced: '\u5df2\u66ff\u6362', error: '\u8bfb\u53d6\u5931\u8d25',
          },
          en: {
            title: 'Remote connection options', details: 'Show invitation details', description: 'View the current invitation status and ID in this browser',
            invitationLabel: 'Invitation ID', none: 'No invitation',
            invitation: 'Invitation ID in additional options', phase: 'Invitation state', reload: 'Refresh connection status',
            loading: 'Loading', ready: 'Not created', creating: 'Creating', pending: 'Waiting for scan', cancelling: 'Cancelling',
            used: 'Used', expired: 'Expired', cancelled: 'Cancelled', replaced: 'Replaced', error: 'Read failed',
          },
        }))
        ctx.slots.inject('settings.remoteConnection.extensions', () => ctx.slots.register({
          name: 'settings.remoteConnection.extensions', id: 'invitation-details',
          order: 10, locale: 'fixtureRemoteConnectionExtension',
        }, Extension))
      },
    }
  },
})
