/** Copy owned by the sidebar terminal feature. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    sidebarTerminal: keyof typeof en
  }
}
/** English terminal copy. */
export const en = {
  'shortcut.noSession': 'Select a session first',
  recoveryFailed: 'Terminal recovery failed: {message}',
  retryRecovery: 'Retry terminal recovery',
  shell: 'Choose shell',
  shellLoading: 'Loading shells…',
  shellEmpty: 'No shells available',
  description: 'Run commands in the Session workspace',
  title: 'Terminal',
  new: 'New terminal',
  loading: 'Reading terminal environment…',
  creating: 'Starting…',
  connecting: 'Connecting…',
  disconnected: 'Disconnected.',
  reconnect: 'Reconnect',
  readonly: 'This view is read-only.',
  control: 'Take control',
  closed: 'Terminal closed.',
  exited: 'Process exited ({code})',
  failed: 'Terminal error: {message}',
  rename: 'Terminal name',
  unavailable: 'Unavailable',
  retry: 'Retry',
  cleanupFailed: 'Terminal “{title}” could not be ended: {message}',
  missingTerminal: 'This terminal no longer exists. Open a new terminal.',
  inputFull: 'The input buffer is full. Reconnect and try again.',
  attachmentEnded: 'The terminal connection ended. Reconnect to continue.',
  invalidOutput: 'The terminal screen could not be received. Reconnect to recover it.',
  terminalLimit: 'The terminal limit has been reached. Close unused terminals and try again. Exited terminals also count toward the limit.',
  'badge.agent': 'Agent',
  'badge.agentHint': 'Opened by the agent. Typing here takes over; the agent can then only read it until you hand it back.',
  'badge.sandbox': 'Sandbox',
  'badge.readOnlyHint': "Commands run in the agent's read-only sandbox, including commands you type here.",
  'badge.workspaceWriteHint': "Commands run in the agent's workspace sandbox, including commands you type here.",
  'handBack.action': 'Hand back to agent',
  'handBack.hint': 'The agent can type into this terminal again; typing here takes over once more.',
  'handBack.confirmTitle': 'Hand this terminal back to the agent?',
  'handBack.confirmBody': "A program may be running in this terminal. After you hand it back, the agent's input goes straight to that program.",
  'handBack.cancel': 'Cancel',
  'handBack.close': 'Close',
} satisfies Record<string, string>
