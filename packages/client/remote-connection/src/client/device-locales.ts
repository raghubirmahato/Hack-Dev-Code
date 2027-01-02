/** Device directory, presence and sign-out messages in Remote connection settings. */
const en = {
  title: 'Device management',
  list: 'Devices',
  order: 'Known current device first, then by most recent sign-in. Devices with no recorded sign-in appear last.',
  loading: 'Loading devices',
  loadFailed: 'Could not load devices',
  reload: 'Reload',
  current: 'This device',
  phone: 'Mobile device',
  desktop: 'Desktop client',
  browser: 'Browser',
  unknownDevice: 'Unknown device',
  browserOnPlatform: '{browser} on {platform}',
  kindOnPlatform: '{kind} on {platform}',
  recent: 'Last sign-in',
  live: 'Online',
  pairing: 'Pairing',
  waitingForConnection: 'Waiting for connection',
  disconnected: 'Offline',
  unknownPresence: 'Connection unknown',
  logout: 'Sign out',
  'confirm.logout': 'Sign out on {name}?',
  'impact.logout': 'This device will need to sign in again to connect.',
  actionFor: '{action} on {name}',
  'logout.completed': 'Signed out associated sessions on {name}',
  'logout.partial': 'Only some sessions on {name} were signed out',
  'logout.failed': 'Could not sign out all sessions on {name}',
  'logout.unknown': 'Could not confirm sign-out on {name}',
  'logout.not-found': '{name} is no longer in the device list',
  'logout.in-progress': 'Sign-out is already in progress on {name}',
  'logout.no-known-issuer': 'No associated sign-ins were found for {name}',
  'logout.unsupported': '{name} does not support remote sign-out',
  'logout.current-device': 'Use another device to sign out {name}',
  'logout.device-required': 'This browser must be recognized before it can sign out {name}',
}

type DeviceLocaleKey = keyof typeof en

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Device management in Remote connection settings. */
    remoteDevices: DeviceLocaleKey
  }
}
/** Dictionaries for the device section's locale registration. */
export const deviceLocales = { en, zh, ja, es, fr, de, ru, pt }
