/** Locale bundles for the agent-preset hero chip, header label, and management section. */

import { guideEn, guideJa, guideEs, guideFr, guideDe, guideRu, guidePt, guideZh, type PresetGuideKey } from './guide-locales.ts'

/** Locale keys these surfaces render. */
export type AgentPresetSettingsKey =
  | PresetGuideKey
  | 'builtInGroup'
  | 'customGroup'
  | 'seatHint'
  | 'composerSeatHint'
  | 'composerSeatLabel'
  | 'composerNoticeTitle'
  | 'composerNoticeBody'
  | 'headerHint'
  | 'nav'
  | 'sectionIntro'
  | 'setDefault'
  | 'view'
  | 'presetStandardName'
  | 'presetStandardDescription'
  | 'presetChatName'
  | 'presetChatDescription'
  | 'presetAgentName'
  | 'presetAgentDescription'
  | 'presetMinimalName'
  | 'presetMinimalDescription'
  | 'inUse'
  | 'noDescription'
  | 'brokenBadge'
  | 'switchRefused'
  | 'advancedSettings'
  | 'enableChat'
  | 'chatHint'
  | 'chatDefaultHint'
  | 'chatSaveError'
  | 'legacyEnabled'
  | 'legacyHint'
  | 'chooseMode'
  | 'legacySaveError'
  | 'modePrompt'
  | 'pluginPrompt'
  | 'close'
  | 'creatorDraft'
  | 'createPlugin'
  | 'createPluginDescription'
  | 'createPluginChecking'
  | 'createPluginUnavailable'
  | 'createPluginMissing'

/** English copy. */
export const en: Record<AgentPresetSettingsKey, string> = {
  ...guideEn,
  builtInGroup: 'Built-in', customGroup: 'Custom',
  sectionIntro: 'Choose the default mode for new tasks. If several modes are available, you can switch before sending the first message.',

  seatHint: 'Choose a mode for your new task',
  composerSeatHint: 'Choose a mode to continue this task',
  composerSeatLabel: 'Session mode: {name}',
  composerNoticeTitle: 'You can switch modes before starting the conversation',
  composerNoticeBody: 'Choose Agent Mode to write code, draft documents, or analyze data. Use Chat mode for questions and web searches.',
  headerHint: 'The mode selected when this task started',
  nav: 'Session modes',

  setDefault: 'Set as new task default',
  view: 'View configuration',

  presetStandardName: 'Legacy mode',
  presetStandardDescription: 'The agent calls tools directly to search, edit files, and run commands. Use this mode for workflows that depend on direct tool calls.',
  presetChatName: 'Chat mode',
  presetChatDescription:
    'A conversation close to DeepSeek Chat on the web. It searches the web and reads links as needed, and does not read or change files or run commands.',
  presetAgentName: 'Agent Mode',
  presetAgentDescription: 'Write code, draft documents, and analyze data. With Computer Use enabled, the agent can work in apps you authorize.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',

  inUse: 'New task default',

  noDescription: 'No description.',
  brokenBadge: 'Failed to load',

  switchRefused: 'Could not switch to {name}: {reason}',
  advancedSettings: 'Advanced settings',
  enableChat: 'Enable Chat mode',
  chatHint: 'When enabled, you can select Chat mode for new tasks.',
  chatDefaultHint: 'Choose another default mode before turning off Chat.',
  chatSaveError: 'Could not save the Chat mode setting. Try again.',
  legacyEnabled: 'Enable legacy mode (formerly Standard mode)',
  legacyHint: 'When enabled, you can select Legacy mode for new tasks.',
  chooseMode: 'Choose a mode',
  legacySaveError: 'Could not save the legacy mode setting. Try again.',
  modePrompt: 'Help me create a custom session mode.',
  pluginPrompt: 'Help me create a DSH plugin.',

  close: 'Close',

  creatorDraft: 'Let the agent create a session mode',
  createPlugin: 'Let the agent create a plugin',
  createPluginDescription: 'Create a DSH plugin in Agent Mode',
  createPluginChecking: 'Checking whether Agent Mode is available',
  createPluginUnavailable: 'Temporarily unavailable. Reopen this menu to retry',
  createPluginMissing: 'Agent Mode is unavailable in this configuration',
}
// The resolution itself is the shared fold in `dsh-agent-preset-registry/display`,
// re-exported here so every surface in this plugin reads one path; the
// Settings plugin list inlines the same fold over this plugin's dictionaries.
export { isBuiltInPreset, presetDisplayText } from '@hackdevcode/dsh-agent-preset-registry/display'
export type { PresetDisplaySource, PresetDisplayText } from '@hackdevcode/dsh-agent-preset-registry/types'
