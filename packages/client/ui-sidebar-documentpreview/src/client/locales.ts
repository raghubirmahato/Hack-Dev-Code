/**
 * `sidebarDocumentPreview` namespace dictionaries.
 *
 * The failure lines are the point of this file: a preview that cannot show a
 * page has to say which of several different things went wrong, and each one
 * suggests a different next step for the reader.
 */

/** Text-preview dictionary key union. */
export type SidebarDocumentPreviewKey = keyof typeof en

/** English dictionary (the key-set source of truth). */
export const en = {
  loading: 'Rendering document...',
  loadMore: 'Load more',
  changed: 'The file has changed, showing the previous content.',
  reloadNow: 'Reload',
  reload: 'Read the file again',
  autoRefresh: 'Auto refresh',
  'autoRefresh.enable': 'Enable auto refresh',
  'autoRefresh.disable': 'Disable auto refresh',
  'wrap.enable': 'Turn on line wrap',
  'wrap.disable': 'Turn off line wrap',
  'wrap.aria': 'Line wrap',
  openWith: 'Open with',
  resourceUnavailable: 'The file resource service is unavailable.',
  rendererUnavailable: 'The {name} preview is unavailable.',
  unsupportedFile: 'Preview is not available for this file type yet.',
  'error.notFound': 'File not found. It may have been moved or deleted.',
  'error.tooLarge': 'This page exceeds the {limit} limit and cannot be read.',
  'error.notText': 'Preview is not available for this file type yet.',
  'error.notRegularFile': 'Not a regular file, nothing to display.',
  'error.unavailable': 'Read failed: {message}',
  retry: 'Retry',
  unsavedTitle: 'Unsaved changes',
  unsavedMessage: 'Your unsaved changes to this file will be lost if you discard them.',
  unsavedDiscard: 'Discard',
  unsavedCancel: 'Cancel',
  'error.saveFailed': 'Save failed: {message}',
  'error.editTooLarge': 'Files above {limit} cannot be edited or saved.',
  'error.notUtf8': 'Not a UTF-8 text file, so it cannot be edited.',
  conflictNotice: 'The file on disk was modified',
  conflictDeleted: 'The file on disk was deleted',
  forceSave: 'Force save',
  forceSaveModifiedMessage: 'Force saving will overwrite the changes made on disk.',
  forceSaveDeletedMessage: 'Force saving will recreate the file with your current text.',
} satisfies Record<string, string>
