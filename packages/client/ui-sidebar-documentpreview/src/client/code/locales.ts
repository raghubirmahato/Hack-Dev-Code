/** Locale-owned code renderer name and CodeBlock controls. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code document implementation name and copy controls. */
    sidebarCodePreview: keyof typeof en
  }
}
/** English dictionary with the same keys. */
export const en = {
  title: 'Code',
  copy: 'Copy',
  copied: 'Copied',
} satisfies Record<keyof typeof en, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'コード',
  'copy': 'コピー',
  'copied': 'コピーしました',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Coder',
  copy: 'Copier',
  copied: 'Copié',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'Код',
  copy: 'Копировать',
  copied: 'Скопировано',
} satisfies Record<keyof typeof en, string>
