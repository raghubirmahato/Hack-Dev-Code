
/** English labels checked against the launcher dictionary. */
export const en: Record<keyof typeof en, string> = {
  launcher: 'NodeJS inspector and Host CPU captures',
  launcherUnread: 'NodeJS inspector and Host CPU captures, {count} not viewed',
  heading: 'Captured stalls',
  empty: 'No captured stalls',
  loading: 'Loading captures',
  failed: 'Could not load captures',
  refresh: 'Refresh',
  openPanel: 'Open NodeJS inspector',
  capturedAt: '{date} {time}',
  date: '{year}-{month}-{day}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Host CPU capture launcher copy. */
    inspectorLauncher: keyof typeof en
  }
}
