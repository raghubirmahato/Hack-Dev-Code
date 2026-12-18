/** System speech-synthesis language mapping and voice affinity used as Live talk fallback. */
import { describe, expect, it } from 'vitest'
import { findSystemVoice, systemVoiceLanguageTag } from '../src/client/system-voice.ts'

interface TestVoice {
  readonly name: string
  readonly lang: string
}

describe('systemVoiceLanguageTag', () => {
  it('expands known English, Hindi, and Nepali hints and accepts other BCP-47 languages', () => {
    expect(systemVoiceLanguageTag('en')).toBe('en-US')
    expect(systemVoiceLanguageTag('HI')).toBe('hi-IN')
    expect(systemVoiceLanguageTag('ne')).toBe('ne-NP')
    expect(systemVoiceLanguageTag('es')).toBe('es')
    expect(systemVoiceLanguageTag('fr-CA')).toBe('fr-CA')
    expect(systemVoiceLanguageTag('zh_cn')).toBe('zh-CN')
    expect(systemVoiceLanguageTag('auto')).toBeUndefined()
    expect(systemVoiceLanguageTag('unknown')).toBeUndefined()
    expect(systemVoiceLanguageTag('')).toBeUndefined()
    expect(systemVoiceLanguageTag('   ')).toBeUndefined()
    expect(systemVoiceLanguageTag(undefined)).toBeUndefined()
    expect(systemVoiceLanguageTag('english')).toBeUndefined()
  })

  it('canonicalizes case, separators, whitespace, subtag order, and redundant Chinese extlangs', () => {
    expect(systemVoiceLanguageTag(' en_us ')).toBe('en-US')
    expect(systemVoiceLanguageTag('\tFR_ca\n')).toBe('fr-CA')
    expect(systemVoiceLanguageTag('zh__Hans--cn')).toBe('zh-Hans-CN')
    expect(systemVoiceLanguageTag('zh-CN-Hans')).toBe('zh-Hans-CN')
    expect(systemVoiceLanguageTag('zh-cmn-Hans-CN')).toBe('zh-Hans-CN')
    expect(systemVoiceLanguageTag('zh-yue-Hant-HK')).toBe('zh-Hant-HK')
    expect(systemVoiceLanguageTag('sr_LATN_rs')).toBe('sr-Latn-RS')
    expect(systemVoiceLanguageTag('es_419')).toBe('es-419')
    expect(systemVoiceLanguageTag('en-US-POSIX')).toBe('en-US-posix')
  })

  it('rejects malformed or automatic hints', () => {
    expect(systemVoiceLanguageTag('AUTO')).toBeUndefined()
    expect(systemVoiceLanguageTag(' Unknown ')).toBeUndefined()
    expect(systemVoiceLanguageTag('e')).toBeUndefined()
    expect(systemVoiceLanguageTag('e-US')).toBeUndefined()
    expect(systemVoiceLanguageTag('en-')).toBeUndefined()
    expect(systemVoiceLanguageTag('-en')).toBeUndefined()
    expect(systemVoiceLanguageTag('123')).toBeUndefined()
    expect(systemVoiceLanguageTag('en-US!')).toBeUndefined()
    expect(systemVoiceLanguageTag('en-u')).toBeUndefined()
  })
})

describe('findSystemVoice', () => {
  it('picks a voice by primary language subtag rather than the first two characters', () => {
    const voices: readonly TestVoice[] = [
      { name: 'English', lang: 'en-US' },
      { name: 'Hindi', lang: 'hi-IN' },
      { name: 'Nepali', lang: 'ne-NP' },
      { name: 'Spanish Spain', lang: 'es-ES' },
      { name: 'Chinese', lang: 'zh-CN' },
      { name: 'Hawaiian', lang: 'haw-US' },
    ]
    expect(findSystemVoice(voices, 'ne-NP')?.name).toBe('Nepali')
    expect(findSystemVoice(voices, 'es-MX')?.name).toBe('Spanish Spain')
    expect(findSystemVoice(voices, 'zh-TW')?.name).toBe('Chinese')
    expect(findSystemVoice(voices, 'haw')?.name).toBe('Hawaiian')
    expect(findSystemVoice(voices, 'ha')).toBeUndefined()
    expect(findSystemVoice(voices, 'fr-FR')).toBeUndefined()
    expect(findSystemVoice([{ name: 'Underscore Nepali', lang: 'ne_NP' }], 'ne-NP')?.name).toBe('Underscore Nepali')
  })

  it('matches exact tags after normalization and prefers them over earlier voices', () => {
    const chinese: readonly TestVoice[] = [
      { name: 'Taiwan', lang: 'zh-TW' },
      { name: 'Mainland', lang: 'zh_CN' },
    ]
    expect(findSystemVoice(chinese, 'ZH_cn')?.name).toBe('Mainland')

    const scripted: readonly TestVoice[] = [
      { name: 'Mainland', lang: 'zh-CN' },
      { name: 'Simplified Mainland', lang: 'zh-Hans-CN' },
    ]
    expect(findSystemVoice(scripted, ' zh_cn_hans ')?.name).toBe('Simplified Mainland')
    expect(findSystemVoice([{ name: 'Extlang', lang: 'zh-cmn-Hans-CN' }], 'zh_cn_hans')?.name).toBe('Extlang')

    const english: readonly TestVoice[] = [
      { name: 'US', lang: 'en-US' },
      { name: 'UK', lang: 'en_gb' },
    ]
    expect(findSystemVoice(english, 'EN_GB')?.name).toBe('UK')
  })

  it('prefers exact region, then the documented regional preference order', () => {
    const regional: readonly TestVoice[] = [
      { name: 'Spanish Spain', lang: 'es-ES' },
      { name: 'Spanish Mexico', lang: 'es-MX' },
    ]
    expect(findSystemVoice(regional, 'es-MX')?.name).toBe('Spanish Mexico')
    expect(findSystemVoice(regional, 'es_AR')?.name).toBe('Spanish Spain')

    const reversed: readonly TestVoice[] = [
      { name: 'Spanish Mexico', lang: 'es-MX' },
      { name: 'Spanish Spain', lang: 'es-ES' },
    ]
    expect(findSystemVoice(reversed, 'es-AR')?.name).toBe('Spanish Spain')

    const english: readonly TestVoice[] = [
      { name: 'Australian', lang: 'en-AU' },
      { name: 'American', lang: 'en-US' },
    ]
    expect(findSystemVoice(english, 'en-GB')?.name).toBe('American')
    expect(findSystemVoice([{ name: 'Australian', lang: 'en-AU' }], 'en-GB')?.name).toBe('Australian')

    expect(findSystemVoice([{ name: 'Brazil', lang: 'pt-BR' }], 'pt-PT')?.name).toBe('Brazil')
    expect(findSystemVoice([{ name: 'Portugal', lang: 'pt-PT' }], 'pt-BR')?.name).toBe('Portugal')
    expect(findSystemVoice([{ name: 'US Spanish', lang: 'es-US' }], 'es-MX')?.name).toBe('US Spanish')
  })

  it('prefers script affinity for explicit scripts and inferred Chinese pairs', () => {
    const scriptOrder: readonly TestVoice[] = [
      { name: 'Traditional', lang: 'zh-TW' },
      { name: 'Simplified', lang: 'zh-CN' },
    ]
    expect(findSystemVoice(scriptOrder, 'zh-Hans')?.name).toBe('Simplified')
    expect(findSystemVoice(scriptOrder, 'zh-Hant')?.name).toBe('Traditional')
    expect(findSystemVoice(scriptOrder, 'zh')?.name).toBe('Simplified')

    const scriptBeforeRegion: readonly TestVoice[] = [
      { name: 'Hant Taiwan', lang: 'zh-TW' },
      { name: 'Hans Singapore', lang: 'zh-Hans-SG' },
    ]
    expect(findSystemVoice(scriptBeforeRegion, 'zh-Hans-CN')?.name).toBe('Hans Singapore')

    const scriptedChinese: readonly TestVoice[] = [
      { name: 'Hans Singapore', lang: 'zh-Hans-SG' },
      { name: 'Hans Mainland', lang: 'zh-Hans-CN' },
    ]
    expect(findSystemVoice(scriptedChinese, 'zh-CN')?.name).toBe('Hans Mainland')

    const chineseRegions: readonly TestVoice[] = [
      { name: 'Mainland', lang: 'zh-CN' },
      { name: 'Hong Kong', lang: 'zh-HK' },
    ]
    expect(findSystemVoice(chineseRegions, 'zh-TW')?.name).toBe('Hong Kong')

    const serbian: readonly TestVoice[] = [
      { name: 'Serbian Cyrillic', lang: 'sr-Cyrl-RS' },
      { name: 'Serbian Latin', lang: 'sr-Latn-RS' },
    ]
    expect(findSystemVoice(serbian, 'sr-Latn')?.name).toBe('Serbian Latin')
    expect(findSystemVoice(serbian, 'sr-Cyrl')?.name).toBe('Serbian Cyrillic')
    expect(findSystemVoice(serbian, 'sr_latn_rs')?.name).toBe('Serbian Latin')
    const neutralSerbian: readonly TestVoice[] = [
      { name: 'Serbian Neutral', lang: 'sr' },
      { name: 'Serbian Cyrillic', lang: 'sr-Cyrl-RS' },
    ]
    expect(findSystemVoice(neutralSerbian, 'sr-Latn')?.name).toBe('Serbian Neutral')
  })

  it('picks a sensible default for generic primary-only requests', () => {
    const englishOrder: readonly TestVoice[] = [
      { name: 'British', lang: 'en-GB' },
      { name: 'American', lang: 'en-US' },
    ]
    expect(findSystemVoice(englishOrder, 'en')?.name).toBe('American')

    const chineseOrder: readonly TestVoice[] = [
      { name: 'Traditional', lang: 'zh-TW' },
      { name: 'Simplified', lang: 'zh-CN' },
    ]
    expect(findSystemVoice(chineseOrder, 'zh')?.name).toBe('Simplified')

    const portugueseOrder: readonly TestVoice[] = [
      { name: 'Portugal', lang: 'pt-PT' },
      { name: 'Brazil', lang: 'pt-BR' },
    ]
    expect(findSystemVoice(portugueseOrder, 'pt')?.name).toBe('Brazil')

    const spanishOrder: readonly TestVoice[] = [
      { name: 'Spanish Mexico', lang: 'es-MX' },
      { name: 'Spanish Spain', lang: 'es-ES' },
    ]
    expect(findSystemVoice(spanishOrder, 'es')?.name).toBe('Spanish Spain')

    const bareExact: readonly TestVoice[] = [
      { name: 'Japanese Japan', lang: 'ja-JP' },
      { name: 'Japanese', lang: 'ja' },
    ]
    expect(findSystemVoice(bareExact, 'ja')?.name).toBe('Japanese')

    const unmapped: readonly TestVoice[] = [
      { name: 'Welsh Cyprus', lang: 'cy-CY' },
      { name: 'Welsh Britain', lang: 'cy-GB' },
    ]
    expect(findSystemVoice(unmapped, 'cy')?.name).toBe('Welsh Cyprus')
  })

  it('never crosses primary languages and returns undefined when nothing matches', () => {
    expect(findSystemVoice<TestVoice>([], 'en-US')).toBeUndefined()
    expect(findSystemVoice([{ name: 'English', lang: 'en-US' }], 'fr-FR')).toBeUndefined()
    expect(findSystemVoice([{ name: 'Spanish', lang: 'es-ES' }], 'pt-BR')).toBeUndefined()
    expect(findSystemVoice([{ name: 'English', lang: 'en-US' }], 'auto')).toBeUndefined()
    expect(findSystemVoice([{ name: 'English', lang: 'en-US' }], 'english')).toBeUndefined()
    expect(findSystemVoice([{ name: 'English', lang: 'en-US' }], '')).toBeUndefined()
    expect(findSystemVoice([{ name: 'Broken', lang: '' }, { name: 'French', lang: 'fr-FR' }], 'fr')?.name).toBe('French')
  })

  it('breaks complete affinity ties by input order deterministically', () => {
    const firstOrder: readonly TestVoice[] = [
      { name: 'First', lang: 'en-ZA' },
      { name: 'Second', lang: 'en-NZ' },
    ]
    expect(findSystemVoice(firstOrder, 'en-KE')?.name).toBe('First')
    expect(findSystemVoice([...firstOrder].reverse(), 'en-KE')?.name).toBe('Second')
    expect(findSystemVoice(firstOrder, 'en-KE')?.name).toBe('First')
  })
})
