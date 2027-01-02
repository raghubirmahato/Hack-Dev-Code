/** Copy of the Select folder dialog. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'directory-browser'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Select folder dialog copy. */
    'directory-browser': DirectoryBrowserLocaleKey
  }
}
/** Every key the dialog translates. */
export type DirectoryBrowserLocaleKey = keyof typeof en

/** English dictionary. */
export const en: Record<DirectoryBrowserLocaleKey, string> = {
  'browser.title': 'Select folder',
  'browser.home': 'Home',
  'browser.newFolder': 'New folder',
  'browser.folderName': 'Folder name',
  'browser.createIn': 'New folder in "{name}"',
  'browser.untitledFolder': 'Untitled folder',
  'browser.create': 'Create',
  'browser.cancel': 'Cancel',
  'browser.open': 'Open',
  'browser.editPath': 'Edit path',
  'browser.loading': 'Loading…',
  'browser.truncated': 'Too many folders to list; only the beginning is shown.',
  'browser.showHidden': 'Show hidden files',
}
