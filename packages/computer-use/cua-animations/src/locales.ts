/**
 * Localized copy for the Computer Use window border hint pill across the eight
 * baseline Hack Dev Code locales.
 *
 * @module @hackdevcode/dsh-cua-animations/locales
 */

/** Localized status strings displayed in the bottom-rim window hint pill. */
export interface HintCopy {
  /** Default text shown while an agent actively keeps the window border lit. */
  readonly automating: string
  /** Compact text shown on narrower windows while an agent actively keeps the window border lit. */
  readonly automatingShort: string
  /** Unified text shown while an agent is blocked on a wait (`agent/paused`). */
  readonly paused: string
  /** Compact text shown on narrower windows while an agent is blocked on a wait (`agent/paused`). */
  readonly pausedShort: string
}

/** Supported baseline locale identifiers for the window hint pill. */
export type HintLocale = 'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt'

/** Default English hint copy used when no locale preference or matching system locale applies. */
export const DEFAULT_HINT_LOCALE: HintLocale = 'en'

/** Complete hint copy catalog keyed by primary BCP 47 language subtag. */
export const HINT_COPY: Readonly<Record<HintLocale, HintCopy>> = {
  en: {
    automating: 'Hack Dev Code is operating',
    automatingShort: 'Operating',
    paused: 'Hack Dev Code is paused',
    pausedShort: 'Paused',
  },
  zh: {
    automating: 'Hack Dev Code \u6b63\u5728\u64cd\u4f5c',
    automatingShort: '\u64cd\u4f5c\u4e2d',
    paused: 'Hack Dev Code \u5df2\u6682\u505c',
    pausedShort: '\u5df2\u6682\u505c',
  },
  ja: {
    automating: 'Hack Dev Code \u304c\u64cd\u4f5c\u4e2d\u3067\u3059',
    automatingShort: '\u64cd\u4f5c\u4e2d',
    paused: 'Hack Dev Code \u306f\u4e00\u6642\u505c\u6b62\u4e2d\u3067\u3059',
    pausedShort: '\u4e00\u6642\u505c\u6b62\u4e2d',
  },
  es: {
    automating: 'Hack Dev Code está operando',
    automatingShort: 'Operando',
    paused: 'Hack Dev Code está en pausa',
    pausedShort: 'En pausa',
  },
  fr: {
    automating: 'Hack Dev Code opère',
    automatingShort: 'Opère',
    paused: 'Hack Dev Code est en pause',
    pausedShort: 'En pause',
  },
  de: {
    automating: 'Hack Dev Code steuert',
    automatingShort: 'Steuert',
    paused: 'Hack Dev Code ist pausiert',
    pausedShort: 'Pausiert',
  },
  ru: {
    automating: 'Hack Dev Code \u0443\u043f\u0440\u0430\u0432\u043b\u044f\u0435\u0442',
    automatingShort: '\u0423\u043f\u0440\u0430\u0432\u043b\u044f\u0435\u0442',
    paused: 'Hack Dev Code \u043f\u0440\u0438\u043e\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d',
    pausedShort: '\u041d\u0430 \u043f\u0430\u0443\u0437\u0435',
  },
  pt: {
    automating: 'Hack Dev Code está operando',
    automatingShort: 'Operando',
    paused: 'Hack Dev Code está pausado',
    pausedShort: 'Pausado',
  },
}

/**
 * Resolve a BCP 47 language tag (such as `zh-CN` or `en-US`) to its matching
 * supported {@link HintLocale}, falling back to `'en'` when unsupported.
 * @param tag - Candidate BCP 47 language tag, or `undefined`.
 * @returns The matched baseline locale id.
 */
export function resolveHintLocale(tag: string | undefined): HintLocale {
  if (tag === undefined) return DEFAULT_HINT_LOCALE
  const primary = tag.trim().toLowerCase().split(/[-_]/u)[0]
  if (primary !== undefined && Object.hasOwn(HINT_COPY, primary)) {
    return primary as HintLocale
  }
  return DEFAULT_HINT_LOCALE
}
