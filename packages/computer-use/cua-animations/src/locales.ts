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
    automating: 'Hack Dev Code 正在操作',
    automatingShort: '操作中',
    paused: 'Hack Dev Code 已暂停',
    pausedShort: '已暂停',
  },
  ja: {
    automating: 'Hack Dev Code が操作中です',
    automatingShort: '操作中',
    paused: 'Hack Dev Code は一時停止中です',
    pausedShort: '一時停止中',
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
    automating: 'Hack Dev Code управляет',
    automatingShort: 'Управляет',
    paused: 'Hack Dev Code приостановлен',
    pausedShort: 'На паузе',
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
