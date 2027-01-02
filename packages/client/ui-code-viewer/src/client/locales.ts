
/** Dictionary keys of the `codeViewer` locale namespace. */
export type CodeViewerLocaleKey = keyof typeof en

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
  matchCase: 'Match case',
  regexp: 'Regular expression',
  wholeWord: 'Whole word',
  close: 'Close search',
  currentMatch: 'Current match',
  onLine: 'On line',
  matchCount: '{current} of {total}',
  noResults: 'No results',
  partial: 'Search includes loaded content only',
  highlightFailed: 'Syntax highlighting failed to load.',
  edit: 'Edit',
  save: 'Save',
  saving: 'Saving...',
  exitEdit: 'Exit edit mode',
} satisfies Record<CodeViewerLocaleKey, string>
