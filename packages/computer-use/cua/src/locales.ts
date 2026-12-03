/** Locale-owned application-access approval messages. */

/** English application-access messages. */
export const en = {
  question: 'Allow agent to control this application via computer use?',
  detail: 'Manage app permissions for all sessions on the plugin page.',
  sessionDetail: 'Once allowed, the agent can view and operate this app for this session.',
  approve: 'Allow for this session',
}

/** Display translations resolved by the Client; wire choices stay unchanged. */
export const applicationAccessDisplay = {
  question: {
    en: en.question,
  },
  detail: { en: en.detail },
  approve: {
    en: en.approve,
  },
}

/** The same messages for a request that only this session's agent asks. */
export const sessionApplicationAccessDisplay = {
  ...applicationAccessDisplay,
  detail: { en: en.sessionDetail },
}

/** Window consent never grants access to sibling windows or application launch. */
export const windowAccessQuestion = {
  en: 'Allow computer use to read, capture and control this window?',
}
/** Launch consent does not grant access to resulting windows. */
export const launchAccessQuestion = {
  en: 'Allow computer use to launch this entry? Window access is requested separately.',
}
