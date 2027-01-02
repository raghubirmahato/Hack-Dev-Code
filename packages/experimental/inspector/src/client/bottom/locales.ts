
/** English labels checked against the bottom-panel dictionary. */
export const en: Record<keyof typeof en, string> = {
  title: 'NodeJS inspector',
  toggle: 'Toggle NodeJS inspector',
  close: 'Collapse',
  resize: 'Resize NodeJS inspector panel',
  frameTitle: 'NodeJS inspector',
  tabsLabel: 'Developer tools views',
  tabError: 'This tab failed to render.',
  panelError: 'This panel failed to render.',
  retry: 'Retry',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Shared Inspector frontend copy. */
    inspectorPanel: keyof typeof en
  }
}
