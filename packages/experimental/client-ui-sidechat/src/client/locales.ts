/** Localized `/side` command, tab text, Session panel section, row actions and operation feedback. */
export const NS = 'sidechat'
/** English side conversation copy. */
export const en: Record<keyof typeof en, string> = {
  'command': 'Side conversation',
  'command.description': 'Branch from the current point and continue in the right sidebar',
  'guide.description': 'Start a conversation from the current context',
  'shortcut.noSession': 'Open a session first',
  'title': 'Side conversation',
  'loading': 'Opening conversation…',
  'openFailed': 'Could not open conversation',
  'createFailed': 'Could not create the side conversation. Try again later.',
  'noTurn': 'This session has no started turn',
  'subagentSource': 'A subagent conversation cannot start a side conversation.',
  'sideSource': 'A side conversation cannot start another side conversation.',
  'action.insertToMain': 'Add to main conversation',
  'action.insertedToMain': 'Added to main conversation',
  'insertUnavailable': 'The main conversation composer cannot be edited right now',
  'section.title': 'Side conversations',
  'menu.rename': 'Rename',
  'menu.copySessionId': 'Copy session ID',
  'menu.delete': 'Delete',
  'rename.title': 'Rename side conversation',
  'rename.field': 'Side conversation name',
  'sessionIdCopied': 'Session ID copied',
  'sessionIdCopyFailed': 'Copy failed. Try again.',
}
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    [NS]: keyof typeof en
  }
}
