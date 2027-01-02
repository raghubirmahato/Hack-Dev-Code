/** Locale-owned code document renderer copy across shipped languages. */
import type { PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'

/** Translation binding for the source renderer's title and failure notice. */
export type CodeBodyLocale = PropsLocale<'sidebarCodePreview'>

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code document renderer name shown in the viewer switcher. */
    sidebarCodePreview: keyof typeof en
  }
}
/** English dictionary with the same keys. */
export const en = {
  title: 'Code',
  failed: 'Could not load the code viewer',
} satisfies Record<keyof typeof en, string>
