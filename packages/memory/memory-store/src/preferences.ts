/**
 * Preferences from what a person says in passing. "No, use Firefox" or "always answer in Nepali" should not have to be
 * said twice, and agents seldom write it down by themselves. When a message sounds like a preference or correction,
 * the reflection on that conversation decides what to remember, and what it replaces: a changed mind must not leave two
 * opposite memories behind.
 * @module @hackdevcode/dsh-memory-store/preferences
 */

import { holdsSecret } from './lessons.ts'

/** Tag of a remembered preference. */
export const PREFERENCE_TAG = 'preference'
/** Start of the tag that holds the last day of something that is over after it. */
const UNTIL = 'until:'
const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u

/**
 * The tag of a fact about something that is over after a day, such as an appointment.
 * @param day - its last day.
 * @returns the tag, or undefined when the day is not written as YYYY-MM-DD.
 */
export function untilTag(day: string): string | undefined {
  return DAY.test(day.trim()) ? `${UNTIL}${day.trim()}` : undefined
}

/** The last day of what a fact is about, or undefined for one that lasts. A free tag that names no day counts for nothing. */
function lastDay(tags: readonly string[]): string | undefined {
  return tags.filter(tag => tag.startsWith(UNTIL)).map(tag => tag.slice(UNTIL.length)).findLast(day => DAY.test(day))
}

/**
 * Whether what a fact is about is over: its last day lies before today where the person is.
 * @param fact - its tags.
 * @returns true when it is; false for a fact without a last day.
 */
export function hasPassed(fact: { readonly tags: readonly string[] }): boolean {
  const day = lastDay(fact.tags)
  if (day === undefined) return false
  const now = new Date()
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-')
  return day < today
}

/**
 * The tags of a fact that is told again: it keeps the old ones and gains the new. An old last day goes when a new one is
 * given or it has passed, since the fact would otherwise stay hidden although the person just said it.
 * @param old - its tags so far.
 * @param told - the tags it comes with now.
 * @returns all that hold now.
 */
export function mergeTags(old: readonly string[], told: readonly string[]): string[] {
  const given = lastDay(told) !== undefined
  return [...old.filter(tag => lastDay([tag]) === undefined || !(given || hasPassed({ tags: [tag] }))), ...told]
}

/**
 * Words a lasting preference, a correction or a personal fact is told with. A wish for the task at hand ("make sure it
 * works", "don't push yet") is none, so those words are left out: each hit can cost a model call.
 */
const SOUNDS_LIKE = new RegExp([
  String.raw`\b(?:always|never|prefer|favou?rite|from now on|next time|in future|every time|by default|remember|keep in mind|call me)\b`,
  String.raw`\bi (?:(?:really )?(?:like|love|hate)|(?:usually |mostly |only )?(?:use|speak)|live|work|study)\b`,
  String.raw`\bi'?m (?:an?|from|called)\b|\bmy (?:name|job|timezone|company|editor|browser|language|laptop|pc)\b`,
  // People and things of theirs, a move, and what they cannot have.
  String.raw`\b(?:my|our) (?:wife|husband|partner|girlfriend|boyfriend|son|daughter|child|children|kids?|baby|mother|father)\b`,
  String.raw`\b(?:my|our) (?:mom|mum|dad|parents|brother|sister|grandmother|grandfather|uncle|aunt|friend|boss|teacher|doctor)\b`,
  String.raw`\b(?:my|our) (?:dog|cat|school|college|university|birthday|address|phone|car|bike)\b`,
  String.raw`\b(?:i|we) (?:moved|got married)\b|\bwe live\b`,
  String.raw`\b(?:i|we) have (?:an?|one|two|three|four) (?:son|daughter|child|kid|brother|sister|dog|cat|allergy)`,
  String.raw`\ballerg(?:y|ic)\b|\b(?:vegetarian|vegan)\b|\bi (?:can'?t|cannot|don'?t|do not|am not allowed to) (?:eat|drink|see|hear|read)\b`,
  String.raw`\b(?:stop (?:using|doing|asking)|changed my mind|i (?:already )?told you)\b|^no,? (?:use|open|play|write)\b`,
].join('|'), 'imu')

/**
 * What to keep of a long message: the sentences that sound as if they should last come first, then its beginning.
 * @param text - the message.
 * @param max - most characters.
 * @returns the message, or its telling parts in their order.
 */
export function tellingPart(text: string, max: number): string {
  if (text.length <= max) return text
  let left = max
  const sentences = text.match(/[^.?!\u0964\n]+[.?!\u0964\n]*/gu) ?? [text]
  const parts = sentences.map((part, index) => ({ part: part.trim(), index, tells: mayHoldPreference(part) }))
  return parts.toSorted((a, b) => Number(b.tells) - Number(a.tells) || a.index - b.index).filter(({ part }) => {
    if (part === '' || part.length + 1 > left) return false
    left -= part.length + 1
    return true
  }).sort((a, b) => a.index - b.index).map(({ part }) => part).join(' ') || text.slice(0, max)
}

/** One thing to remember. */
export interface LearnedPreference {
  readonly fact: string
  readonly topic: string
  /** Tag with the last day of something that is over after it; a preference and a lasting fact have none. */
  readonly until?: string
}

/** Something of the person's with a day or time: "my exam is on 5 March", "they moved my appointment to Friday". */
const THEIR_DATE = new RegExp(String.raw`\b(?:my|our)\b[^.?!\n]{1,80}\b(?:on|at|to|until|by|is|from|for|due|starts?)\b[^.?!\n]{0,20}`
  + String.raw`(?:\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b`
  + String.raw`|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b`
  + String.raw`|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b`
  + String.raw`|\b(?:tomorrow|tonight)\b|\b\d{1,2}(?::\d{2}|\s?[ap]m)\b)`, 'iu')

/** Devanagari words by how they sound, as parts of patterns. */
const DEVANAGARI = {
  // From now on, always.
  abaDekhi: '\u0905\u092C ?\u0926\u0947\u0916[\u093F\u0940]',
  abSe: '\u0905\u092C ?\u0938\u0947',
  sadhai: '\u0938\u0927[\u0948\u0947][\u0902\u0901]',
  hamesha: '\u0939\u092E\u0947\u0936\u093E',
  // To me, I, my.
  malai: '\u092E\u0932\u093E\u0908',
  mujhe: '\u092E\u0941\u091D\u0947|\u092E\u0941\u091D\u0915\u094B',
  ma: '\u092E|\u0939\u093E\u092E\u0940',
  main: '\u092E\u0948\u0902',
  mero: '\u092E\u0947\u0930\u094B|\u092E\u0947\u0930\u093E|\u092E\u0947\u0930\u0940',
  hamro: '\u0939\u093E\u092E\u094D\u0930\u094B|\u0939\u092E\u093E\u0930\u093E',
  // Liking, allergy.
  manPar: '\u092E\u0928 ?\u092A\u0930',
  pasand: '\u092A\u0938(?:\u0928\u094D|\u0902)\u0926',
  accha: '\u0905\u091A\u094D\u091B\u093E (?:\u0928\u0939\u0940\u0902 )?\u0932\u0917\u0924\u093E',
  allergy: '\u090F\u0932\u0930\u094D\u091C\u0940',
  // Name, is.
  naam: '\u0928\u093E\u092E',
  ho: '\u0939\u094B|\u0939\u0948',
  // I live, speak, eat, drink; I work, use; I do not eat, drink.
  baschu: '(?:\u092C\u0938\u094D|\u092C\u094B\u0932\u094D|\u0916\u093E\u0928\u094D|\u092A\u093F\u0909\u0901)\u091B[\u0941\u094C]',
  garchu: '(?:\u0915\u093E\u092E|\u092A\u094D\u0930\u092F\u094B\u0917) \u0917\u0930\u094D\u091B[\u0941\u094C]',
  khanna: '\u0916\u093E\u0928\u094D\u0928[\u0901]?|\u0916\u093E\u0901\u0926\u093F\u0928'
    + '|\u092A\u093F\u0909\u0901\u0926\u093F\u0928',
  // The same in Hindi.
  rehta: '(?:\u0930\u0939\u0924|\u092C\u094B\u0932\u0924|\u0916\u093E\u0924'
    + '|\u092A\u0940\u0924)[\u093E\u0940\u0947] \u0939\u0942[\u0901\u0902]',
  karta: '(?:\u0915\u093E\u092E'
    + '|\u0907\u0938\u094D\u0924\u0947\u092E\u093E\u0932) \u0915\u0930\u0924[\u093E\u0940\u0947] \u0939\u0942[\u0901\u0902]',
  nahiKhata: '\u0928\u0939\u0940\u0902 (?:\u0916\u093E\u0924|\u092A\u0940\u0924)[\u093E\u0940\u0947]',
  // Tomorrow, the day after, weekdays; by a day.
  bholi: '\u092D\u094B\u0932\u093F|\u092A\u0930\u094D\u0938\u093F',
  bar: '(?:\u0906\u0907\u0924|\u0938\u094B\u092E|\u092E\u0902\u0917\u0932|\u092E\u0919\u094D\u0917\u0932'
    + '|\u092C\u0941\u0927|\u092C\u093F\u0939[\u0940\u093F]|\u0936\u0941\u0915\u094D\u0930|\u0936\u0928\u093F)\u092C\u093E\u0930',
  var: '(?:\u0930\u0935\u093F|\u0907\u0924|\u0938\u094B\u092E|\u092E\u0902\u0917\u0932|\u092C\u0941\u0927'
    + '|\u0917\u0941\u0930\u0941|\u0936\u0941\u0915\u094D\u0930|\u0936\u0928\u093F)\u0935\u093E\u0930',
  samma: '\u0938\u092E\u094D\u092E|\u0924\u0915',
  // Particles and words after "my name" that ask to do something with it.
  ko: '\u0915\u094B|\u0915\u093E|\u0915\u0940|\u0915\u0947|\u0932\u0947|\u0938\u0947|\u0932\u093E\u0908'
    + '|\u092E\u0947\u0902|\u0915\u094D\u092F\u093E'
    + '|\u092C\u0926\u0932|\u092C\u0926\u0932\u094B'
    + '|\u0939\u091F\u093E|\u0939\u091F\u093E\u090A|\u0939\u091F\u093E\u0913|\u0930\u093E\u0916|\u0930\u0916|\u0930\u0916\u094B',
} as const

/** Whole words: \b knows only ASCII letters, and in Devanagari vowel signs are marks. */
const LETTER = String.raw`[\p{L}\p{M}\p{N}_]`
const words = (...forms: string[]): string => `(?<!${LETTER})(?:${forms.join('|')})(?!${LETTER})`
const startOf = (...forms: string[]): string => `(?<!${LETTER})(?:${forms.join('|')})`
/** A few words of the same sentence. */
const NEAR = String.raw`[^.?!\u0964\n]{0,40}?`
const MY = words('mero|mera|meri|hamro', DEVANAGARI.mero, DEVANAGARI.hamro)
/** A name that is told, not one that is asked for or to be changed. */
const NAME = `${words('na+m', DEVANAGARI.naam)}(?!\\s+${
  words('ko|ka|ki|ke|k|le|se|lai|ma|mein|kya|change|badal|hata|rakh', DEVANAGARI.ko)})`
/** Not "by tomorrow", which is said of the task at hand. */
const NOT_BY = String.raw`(?!\s*(?:samma|tak|${DEVANAGARI.samma}))`
/** Nepali "I ..." as people type it: baschu, baschhu, basxu. */
const CHU = 'n?(?:chh?|x)a?u'
const LATIN_DAYS = 'bholi|parsi|(?:a+ita|som|mangal|budha?|bihi|sh?ukra|sh?ani)bar|(?:ravi|it|som|mangal|budh|guru|sh?ukra|sh?ani)[vw]ar'
  + '|(?:mon|tues|wednes|thurs|fri|satur|sun)day'

/**
 * The same in Nepali and Hindi, in Latin letters and in Devanagari, by clear forms only. "ma", "main" and "kal" alone
 * are common in requests and in code, so they count only together with a word of liking, habit, name or living.
 */
const NEPALI_OR_HINDI = new RegExp([
  // From now on; always.
  words('aba ?(?:dekhi|bata)|ab ?se|sadhain?|(?:ha|hu)mesha', DEVANAGARI.abaDekhi, DEVANAGARI.abSe, DEVANAGARI.sadhai, DEVANAGARI.hamesha),
  // I like; I am allergic to.
  words('malai|mujhe|mujhko', DEVANAGARI.malai, DEVANAGARI.mujhe) + NEAR + startOf(
    'man ?par|pasand|ramro lag(?:chh?a|xa|dain)|achh?a (?:nahin? )?lagta|allerg',
    DEVANAGARI.manPar, DEVANAGARI.pasand, DEVANAGARI.accha, DEVANAGARI.allergy),
  // My name; my sister's name is.
  `${words('mero|mera', DEVANAGARI.mero)} ${NAME}`,
  MY + NEAR + NAME + NEAR + words('ho|hai', DEVANAGARI.ho),
  // I live, work, speak, use, eat; I do not eat.
  words('ma|hami') + NEAR + words(`(?:bas|bol|kha+n|piu|(?:kaam|kam|use|prayog) gar)${CHU}|kha+(?:n|d|nd)i?na|piu(?:n|d|nd)ina`),
  words(DEVANAGARI.ma) + NEAR + words(DEVANAGARI.baschu, DEVANAGARI.garchu, DEVANAGARI.khanna),
  words('main?') + NEAR + words(
    '(?:reh?t|raht|bolt|khat|peet|(?:kaam|kam|use|istemal) kart)[aei] h(?:u|un|oo|oon)', 'nahin? (?:khat|peet)[aei]'),
  words(DEVANAGARI.main) + NEAR + words(DEVANAGARI.rehta, DEVANAGARI.karta, DEVANAGARI.nahiKhata),
  // Something of mine tomorrow, the day after or on a weekday; Devanagari case endings are written onto the word.
  MY + NEAR + words(LATIN_DAYS) + NOT_BY,
  MY + NEAR + startOf(DEVANAGARI.bholi, DEVANAGARI.bar, DEVANAGARI.var) + NOT_BY,
].join('|'), 'iu')

/**
 * Whether a message may hold a preference or a date of the person's, so it is worth one short call.
 * @param text - what the person said.
 * @returns true when it sounds like one.
 */
export function mayHoldPreference(text: string): boolean {
  return text.trim().length >= 6
    && (SOUNDS_LIKE.test(text) || THEIR_DATE.test(text) || NEPALI_OR_HINDI.test(text.normalize('NFC')))
}

/** Nepali verbs as people type them, up to the ending that says not. */
const NEPALI_STEMS = 'kha+|piu|gar|ga|ja|bas|bol|her|sun|kin|lagau|la|man ?par|manpar|man|rakh|lekh|padh|sak|hu|par|mil|chaha|paun?|dekh|jan|aa?u|di'
/**
 * Words of Nepali and Hindi in Latin letters that say not. "khanna" is also a family name, so with a capital inside a
 * sentence it counts for nothing.
 */
const SAYS_NOT = new RegExp(String.raw`(?<![\p{L}\p{N}_./-])(?:(?:${NEPALI_STEMS})(?:n?d[ae]?i?n[ae]?u?|nna|i?nna|enau?|ina)|chh?ai?na|haina|nahi+n?|nahee`
  + String.raw`|mat (?:kar|kha|ja|bol|use|de|lo|rakh)\p{L}*)(?![\p{L}\p{N}_]|[./-][\p{L}\p{N}])`, 'gu')
/** English words and names that look like one of them. */
const NO_NOT = new Set(['china', 'dina', 'gina', 'gana', 'mana', 'jana', 'khana', 'hunt', 'janna', 'sunna', 'manna', 'lana', 'diana', 'garden'])

/**
 * A note on the words of a message that turn its meaning round in Nepali or Hindi typed in Latin letters. Models read
 * "Ma masu khanna" (I do not eat meat) as its opposite now and then, however clearly their instructions explain it.
 * @param text - what the person said.
 * @returns the note to put beside the message, or an empty text.
 */
export function sayingNot(text: string): string {
  const plain = text.replace(/^\p{Lu}/gmu, letter => letter.toLowerCase())
  const found = [...new Set(plain.match(SAYS_NOT) ?? [])].filter(word => !NO_NOT.has(word)).slice(0, 5)
  if (found.length === 0) return ''
  const eats = found.some(word => /^kha+n?n[nd]/u.test(word)) ? ' ("khanna" = do NOT eat, "khanchhu" = eat)' : ''
  return `In the person's message, ${found.map(word => `"${word}"`).join(', ')} says NOT, if it is Nepali or Hindi${eats}: `
    + 'that sentence tells what they do NOT do, have or want. Answer and store it that way round.'
}

/** The person as the one who does, wants or cannot do something, not somebody or something of theirs. */
const ABOUT_THE_PERSON = new RegExp(String.raw`\b(?:the )?(?:user|person) (?:(?:always|never|usually|only|also|really|strongly|generally) )?`
  + String.raw`(?:prefers?|wants?|likes?|dislikes?|hates?|loves?|needs?|avoids?|expects?|asked|asks|cannot|can't|does(?: not|n't)|must|rounds?|writes?|reads?|`
  + String.raw`speaks?|uses?|lives?|works?|studies|eats?|drinks?|is (?!called)\w+|has (?:an?|no) \w+)\b`, 'iu')
/** A fact worded as a rule: "Always save reports as text". */
const RULE = /^(?:always|never|do not|don't|prefer|use|avoid|when|whenever|for (?:every|all|any))\b/iu

/**
 * Whether a fact holds for whatever the person asks for next: how they want things, what they cannot have, who they
 * are. Such a fact is needed exactly when nobody mentions it, so it cannot wait until somebody asks. Something that is
 * over after a day never is one.
 * @param fact - its text and tags.
 * @returns whether it is a standing one.
 */
export function isStanding(fact: { readonly content: string; readonly tags: readonly string[] }): boolean {
  return lastDay(fact.tags) === undefined
    && (fact.tags.includes(PREFERENCE_TAG) || ABOUT_THE_PERSON.test(fact.content) || RULE.test(fact.content))
}

/**
 * Read the model's answer.
 * @param answer - its answer.
 * @param known - ids that may be named.
 * @returns what to remember, at most four things, the ids that no longer hold, and those the person wants gone for good.
 */
export function parsePreferences(
  answer: Readonly<Record<string, unknown>> | undefined, known: ReadonlySet<string>,
): { remember: LearnedPreference[]; outdated: string[]; forget: string[] } {
  const list: unknown = answer?.['remember']
  const ids = (value: unknown): string[] =>
    (Array.isArray(value) ? value : []).filter((id): id is string => typeof id === 'string' && known.has(id)).slice(0, 4)
  const remember = (Array.isArray(list) ? list : []).slice(0, 4).flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return []
    const fact = 'fact' in item && typeof item.fact === 'string' ? item.fact.replace(/\s+/gu, ' ').trim().slice(0, 300) : ''
    if (fact.length < 8 || holdsSecret(fact)) return []
    const until = 'until' in item && typeof item.until === 'string' ? untilTag(item.until) : undefined
    return [{
      fact, topic: 'topic' in item && typeof item.topic === 'string' ? item.topic.trim().toLowerCase().slice(0, 40) : '',
      ...until === undefined ? {} : { until },
    }]
  })
  return { remember, outdated: ids(answer?.['outdated']), forget: ids(answer?.['forget']) }
}
