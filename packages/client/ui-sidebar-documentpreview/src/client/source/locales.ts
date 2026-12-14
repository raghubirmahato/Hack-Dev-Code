/** Locale-owned source preview controls and CodeMirror search phrases. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** New file preview editor controls and its General settings switch. */
    sidebarSourcePreview: keyof typeof en
  }
}
/** English dictionary with the same keys. */
export const en = {
  editor: 'Code',
  loading: 'Rendering document...',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed. Try again.',
  search: 'Find in file',
  find: 'Find',
  next: 'Next',
  previous: 'Previous',
  all: 'Select all matches',
  matchCase: 'Match case',
  regexp: 'Regular expression',
  wholeWord: 'Whole word',
  close: 'Close search',
  currentMatch: 'Current match',
  onLine: 'On line',
  partial: 'Search includes loaded content only',
  highlightFailed: 'Syntax highlighting failed to load.',
  selectionLimited: 'Selected the first {count} matches only.',
  'settings.title': 'Enable new file preview',
  'settings.error': "Couldn't save this setting. Try again.",
} satisfies Record<string, string>
