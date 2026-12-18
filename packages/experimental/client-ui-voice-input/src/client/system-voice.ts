/** Language-tag selection and voice affinity matching for the browser speech-synthesis fallback used by Live talk. */

/** Browser-friendly BCP-47 tags for languages whose short hint is commonly expanded. */
const SYSTEM_VOICE_LANGUAGE_TAGS: Readonly<Record<string, string>> = {
  en: 'en-US',
  hi: 'hi-IN',
  ne: 'ne-NP',
}

/**
 * Deterministic region affinity per primary language. The first region is the likely default for a
 * primary-only request; later regions are fallbacks when the requested region has no installed voice.
 * Languages absent from this table fall back to the first installed voice with the same primary language.
 */
const LANGUAGE_REGION_PREFERENCES: Readonly<Record<string, readonly string[]>> = {
  ar: ['SA', 'EG', 'AE'],
  bn: ['BD', 'IN'],
  de: ['DE', 'AT', 'CH'],
  en: ['US', 'GB', 'AU', 'CA', 'IN'],
  es: ['ES', 'MX', 'US', '419', 'AR', 'CO'],
  fr: ['FR', 'CA'],
  hi: ['IN'],
  id: ['ID'],
  it: ['IT'],
  ja: ['JP'],
  ko: ['KR'],
  ms: ['MY'],
  ne: ['NP'],
  nl: ['NL', 'BE'],
  pl: ['PL'],
  pt: ['BR', 'PT'],
  ru: ['RU'],
  sv: ['SE'],
  th: ['TH'],
  tr: ['TR'],
  uk: ['UA'],
  vi: ['VN'],
  zh: ['CN', 'TW', 'HK', 'SG'],
}

/** Scripts conventionally used by Chinese voices in each region. */
const CHINESE_REGION_SCRIPTS: Readonly<Record<string, string>> = {
  CN: 'Hans',
  SG: 'Hans',
  MY: 'Hans',
  TW: 'Hant',
  HK: 'Hant',
  MO: 'Hant',
}

/** Chinese variety subtags that are redundant extlangs after `zh` (for example `zh-cmn-Hans-CN`). */
const CHINESE_EXTLAYS: readonly string[] = ['cmn', 'yue', 'wuu', 'nan', 'hak', 'hsn', 'gan', 'cjy', 'cdo', 'cpx', 'czh', 'czo', 'mnp', 'lzh']

interface ParsedLanguageTag {
  readonly language: string
  readonly script: string | undefined
  readonly region: string | undefined
  readonly canonical: string
}

/**
 * Parse and canonicalize a practical BCP-47 language tag.
 * Case, `_` or whitespace separators, script/region ordering, and redundant Chinese extlangs are
 * normalized; the primary language must be a 2-3 letter subtag and every subtag 2-8 alphanumerics.
 * @param value - tag text such as `en`, `zh_cn`, `zh-Hans-CN`, `zh-CN-Hans`, or `zh-cmn-Hans-CN`.
 * @returns canonical subtags, or undefined when the text is not a supported language tag.
 */
function parseLanguageTag(value: string): ParsedLanguageTag | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const parts = trimmed.toLowerCase().split(/[\s_-]+/)
  const language = parts[0]
  if (language === undefined || !/^[a-z]{2,3}$/.test(language)) return undefined
  let script: string | undefined
  let region: string | undefined
  const extras: string[] = []
  for (const raw of parts.slice(1)) {
    if (!/^[a-z0-9]{2,8}$/.test(raw)) return undefined
    if (script === undefined && /^[a-z]{4}$/.test(raw)) {
      script = raw.charAt(0).toUpperCase() + raw.slice(1)
      continue
    }
    if (region === undefined && (/^[a-z]{2}$/.test(raw) || /^[0-9]{3}$/.test(raw))) {
      region = raw.toUpperCase()
      continue
    }
    if (language === 'zh' && CHINESE_EXTLAYS.includes(raw)) continue
    extras.push(raw)
  }
  const canonical = [language, script, region, ...extras]
    .filter((part): part is string => part !== undefined)
    .join('-')
  return { language, script, region, canonical }
}

/**
 * Resolve the script a tag implies: an explicit script wins, and Chinese tags infer Hans/Hant from
 * their region. A bare `zh` request defaults to Hans as the likely default, while a bare `zh` voice
 * keeps an unknown script so it remains a neutral fallback.
 * @param parsed - parsed language tag.
 * @param isRequest - whether the tag is the requested tag rather than an installed voice tag.
 * @returns the script subtag, or undefined when unknown.
 */
function effectiveScript(parsed: ParsedLanguageTag, isRequest: boolean): string | undefined {
  if (parsed.script !== undefined) return parsed.script
  if (parsed.language !== 'zh') return undefined
  if (parsed.region !== undefined) return CHINESE_REGION_SCRIPTS[parsed.region]
  return isRequest ? 'Hans' : undefined
}

/**
 * Rank script compatibility: an equal known script is best, an unknown script on either side is
 * neutral, and a known different script is worst.
 * @param requestScript - script implied by the requested tag, when known.
 * @param voiceScript - script implied by the voice tag, when known.
 * @returns 2 for a script match, 1 for neutral/unknown, and 0 for a known mismatch.
 */
function scriptRank(requestScript: string | undefined, voiceScript: string | undefined): number {
  if (requestScript === undefined || voiceScript === undefined) return 1
  return requestScript === voiceScript ? 2 : 0
}

/**
 * Rank region affinity within the same primary language. An exact region match is best, then the
 * language's documented region preference order, then a region-neutral voice, then other regions.
 * @param language - lowercased primary language subtag.
 * @param requestRegion - region requested by the tag, when present.
 * @param voiceRegion - region advertised by the voice, when present.
 * @returns a lower number for a closer regional match.
 */
function regionRank(language: string, requestRegion: string | undefined, voiceRegion: string | undefined): number {
  const preferences = LANGUAGE_REGION_PREFERENCES[language] ?? []
  if (requestRegion !== undefined && voiceRegion === requestRegion) return 0
  if (voiceRegion !== undefined) {
    const index = preferences.indexOf(voiceRegion)
    if (index >= 0) return 1 + index
    return 2 + preferences.length
  }
  return 1 + preferences.length
}

/**
 * Resolve a detected language hint to a BCP-47 tag accepted by `SpeechSynthesisUtterance.lang`.
 * Known languages use an explicit regional tag; other well-formed hints are canonicalized
 * (lowercase language, Titlecase script, uppercase region, hyphen separators).
 * @param languageHint - detected or configured language code such as `en`, `ne`, `es`, `fr-CA`, or `zh_cn`.
 * @returns a canonical BCP-47 tag, or undefined when the hint is missing, automatic, or not a language tag.
 */
export function systemVoiceLanguageTag(languageHint: string | undefined): string | undefined {
  if (languageHint === undefined) return undefined
  const parsed = parseLanguageTag(languageHint)
  if (parsed === undefined) return undefined
  return SYSTEM_VOICE_LANGUAGE_TAGS[parsed.canonical] ?? parsed.canonical
}

/**
 * Pick the installed system voice for a BCP-47 tag. Selection is deterministic and stays within the
 * requested primary language: an exact tag match wins, then the same script (explicit or inferred
 * for Chinese regions), then exact region, the language's documented region preference order,
 * a region-neutral voice, and finally voice order for remaining ties.
 * @param voices - installed speech-synthesis voices from `speechSynthesis.getVoices()`.
 * @param tag - language tag such as `hi-IN`, `es-MX`, `zh-TW`, or `es`.
 * @returns the best matching voice, or undefined when no voice matches the primary language.
 */
export function findSystemVoice<T extends { readonly lang: string }>(voices: readonly T[], tag: string): T | undefined {
  const wanted = parseLanguageTag(tag)
  if (wanted === undefined) return undefined
  const wantedScript = effectiveScript(wanted, true)
  let best: T | undefined
  let bestScriptRank = -1
  let bestRegionRank = Number.POSITIVE_INFINITY
  for (const voice of voices) {
    const parsed = parseLanguageTag(voice.lang)
    if (parsed === undefined || parsed.language !== wanted.language) continue
    if (parsed.canonical === wanted.canonical) return voice
    const candidateScriptRank = scriptRank(wantedScript, effectiveScript(parsed, false))
    const candidateRegionRank = regionRank(wanted.language, wanted.region, parsed.region)
    const better = candidateScriptRank > bestScriptRank
      || (candidateScriptRank === bestScriptRank && candidateRegionRank < bestRegionRank)
    if (best === undefined || better) {
      best = voice
      bestScriptRank = candidateScriptRank
      bestRegionRank = candidateRegionRank
    }
  }
  return best
}
