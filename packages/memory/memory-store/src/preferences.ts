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

/**
 * Words a lasting preference, a correction or a personal fact is told with. A wish for the task at hand ("make sure it
 * works", "don't push yet") is none, so those words are left out: each hit can cost a model call.
 */
const SOUNDS_LIKE = new RegExp([
  String.raw`\b(?:always|never|prefer|favou?rite|from now on|next time|in future|every time|by default|remember|keep in mind|call me)\b`,
  String.raw`\bi (?:(?:really )?(?:like|love|hate)|(?:usually |mostly |only )?(?:use|speak)|live|work|study)\b`,
  String.raw`\bi'?m (?:an?|from|called)\b|\bmy (?:name|job|timezone|company|editor|browser|language|laptop|pc)\b`,
  String.raw`\b(?:stop (?:using|doing|asking)|changed my mind|i (?:already )?told you)\b|^no,? (?:use|open|play|write)\b`,
].join('|'), 'imu')

/** One thing to remember. */
export interface LearnedPreference {
  readonly fact: string
  readonly topic: string
}

/**
 * Whether a message may hold a preference, so it is worth one short call.
 * @param text - what the person said.
 * @returns true when it sounds like one.
 */
export function mayHoldPreference(text: string): boolean {
  return text.trim().length >= 6 && SOUNDS_LIKE.test(text)
}

/** The person as the one who does, wants or cannot do something, not somebody or something of theirs. */
const ABOUT_THE_PERSON = new RegExp(String.raw`\b(?:the )?(?:user|person) (?:(?:always|never|usually|only|also|really|strongly|generally) )?`
  + String.raw`(?:prefers?|wants?|likes?|dislikes?|hates?|loves?|needs?|avoids?|expects?|asked|asks|cannot|can't|does(?: not|n't)|must|rounds?|writes?|reads?|`
  + String.raw`speaks?|uses?|lives?|works?|studies|eats?|drinks?|is (?!called)\w+|has (?:an?|no) \w+)\b`, 'iu')
/** A fact worded as a rule: "Always save reports as text". */
const RULE = /^(?:always|never|do not|don't|prefer|use|avoid|when|whenever|for (?:every|all|any))\b/iu

/**
 * Whether a fact holds for whatever the person asks for next: how they want things, what they cannot have, who they
 * are. Such a fact is needed exactly when nobody mentions it, so it cannot wait until somebody asks.
 * @param fact - its text and tags.
 * @returns whether it is a standing one.
 */
export function isStanding(fact: { readonly content: string; readonly tags: readonly string[] }): boolean {
  return fact.tags.includes(PREFERENCE_TAG) || ABOUT_THE_PERSON.test(fact.content) || RULE.test(fact.content)
}

/**
 * Read the model's answer.
 * @param answer - its answer.
 * @param known - ids that may be outdated.
 * @returns what to remember, at most four things, and the ids to forget.
 */
export function parsePreferences(
  answer: Readonly<Record<string, unknown>> | undefined, known: ReadonlySet<string>,
): { remember: LearnedPreference[]; outdated: string[] } {
  const list: unknown = answer?.['remember'], gone: unknown = answer?.['outdated']
  const remember = (Array.isArray(list) ? list : []).slice(0, 4).flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return []
    const fact = 'fact' in item && typeof item.fact === 'string' ? item.fact.replace(/\s+/gu, ' ').trim().slice(0, 300) : ''
    if (fact.length < 8 || holdsSecret(fact)) return []
    return [{ fact, topic: 'topic' in item && typeof item.topic === 'string' ? item.topic.trim().toLowerCase().slice(0, 40) : '' }]
  })
  return { remember, outdated: (Array.isArray(gone) ? gone : []).filter((id): id is string => typeof id === 'string' && known.has(id)).slice(0, 4) }
}
