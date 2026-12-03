/** Localized `/side` command, tab text and operation feedback. */
export const NS = 'sidechat'

/** English side conversation copy. */
export const en = {
  'command': 'Side conversation',
  'command.description': 'Branch from the current point and continue in the right sidebar',
  'title': 'Side conversation',
  'loading': 'Opening conversation…',
  'openFailed': 'Could not open conversation',
  'createFailed': 'Could not create the side conversation. Try again later.',
  'noTurn': 'This session has no completed turn',
  'subagentSource': 'A subagent conversation cannot start a side conversation.',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    [NS]: keyof typeof en
  }
}
