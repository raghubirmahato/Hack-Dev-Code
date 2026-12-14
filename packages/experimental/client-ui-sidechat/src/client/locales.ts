/** Localized `/side` command, tab text, Session panel section, row actions and operation feedback. */
export const NS = 'sidechat'
/** English side conversation copy. */
export const en = {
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
  'menu.archive': 'Archive',
  'rename.title': 'Rename side conversation',
  'rename.field': 'Side conversation name',
  'sessionIdCopied': 'Session ID copied',
  'sessionIdCopyFailed': 'Copy failed. Try again.',
  'archived': 'Side conversation archived. ',
  'stoppedAndArchived': 'Side conversation stopped and archived. ',
  'archive.undo': 'Undo',
  'archiveFailed': 'Could not archive the side conversation. Try again later.',
  'unarchiveFailed': 'Could not restore the side conversation. Try again later.',
  'archive.confirm.title': 'Stop and archive this side conversation?',
  'archive.confirm.desc': '“{title}” still has work in progress. Archiving stops it first; only Undo on the archive notice restores a side conversation, and stopped work does not resume on its own.',
  'archive.confirm.activity': 'Work that will be stopped',
  'archive.confirm.turn': 'The turn in progress',
  'archive.confirm.subagents.one': '{n} running subagent: {names}',
  'archive.confirm.subagents.other': '{n} running subagents: {names}',
  'archive.confirm.jobs.one': '{n} background job: {names}',
  'archive.confirm.jobs.other': '{n} background jobs: {names}',
  'archive.confirm.schedules.one': '{n} scheduled reminder: {names}',
  'archive.confirm.schedules.other': '{n} scheduled reminders: {names}',
  'archive.confirm.other.one': '{n} other item of work ({kind})',
  'archive.confirm.other.other': '{n} other items of work ({kind})',
  'archive.confirm.listSeparator': ', ',
  'archive.confirm.action': 'Stop and archive',
  'archive.confirm.pending': 'Stopping and archiving…',
}
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    [NS]: keyof typeof en
  }
}
