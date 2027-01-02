/** Short sentences Live talk says itself, in the language the person speaks. */

/** What Live talk says without the agent. */
export type LivePhrase = 'stopped' | 'failed' | 'approval' | 'notHeard' | 'notSent' | 'yes' | 'off' | 'onScreen' | 'working' | 'credit' | 'connection'

const PHRASES: Readonly<Record<'en' | 'hi' | 'ne', Readonly<Record<LivePhrase, string>>>> = {
  en: {
    stopped: 'Okay, stopped.',
    failed: 'That did not work. The details are on the screen.',
    approval: 'I need your permission. Please look at the screen.',
    notHeard: 'I could not understand that. Please say it again.',
    notSent: 'I could not pass that on. Please say it again.',
    yes: 'Yes?',
    working: 'Working on it.',
    credit: 'The credit of your AI provider is used up. Please top it up or choose another model.',
    connection: 'I cannot reach the AI service. Please check the internet connection.',
    off: 'Live is off.',
    onScreen: 'The answer is on the screen.',
  },
  hi: {
    stopped: '\u0920\u0940\u0915 \u0939\u0948, \u0930\u094b\u0915 \u0926\u093f\u092f\u093e\u0964',
    failed: '\u0935\u0939 \u0928\u0939\u0940\u0902 \u0939\u094b \u092a\u093e\u092f\u093e\u0964 \u091c\u093e\u0928\u0915\u093e\u0930\u0940 \u0938\u094d\u0915\u094d\u0930\u0940\u0928 \u092a\u0930 \u0939\u0948\u0964',
    approval: '\u092e\u0941\u091d\u0947 \u0906\u092a\u0915\u0940 \u0905\u0928\u0941\u092e\u0924\u093f \u091a\u093e\u0939\u093f\u090f\u0964 \u0915\u0943\u092a\u092f\u093e \u0938\u094d\u0915\u094d\u0930\u0940\u0928 \u0926\u0947\u0916\u093f\u090f\u0964',
    notHeard: '\u092e\u0948\u0902 \u0938\u092e\u091d \u0928\u0939\u0940\u0902 \u092a\u093e\u092f\u093e\u0964 \u0915\u0943\u092a\u092f\u093e \u092b\u093f\u0930 \u0938\u0947 \u092c\u094b\u0932\u093f\u090f\u0964',
    notSent: '\u0935\u0939 \u0906\u0917\u0947 \u0928\u0939\u0940\u0902 \u092a\u0939\u0941\u0901\u091a\u093e\u0964 \u0915\u0943\u092a\u092f\u093e \u092b\u093f\u0930 \u0938\u0947 \u092c\u094b\u0932\u093f\u090f\u0964',
    yes: '\u091c\u0940?',
    working: '\u0915\u093e\u092e \u091a\u0932 \u0930\u0939\u093e \u0939\u0948\u0964',
    credit: 'AI \u0938\u0947\u0935\u093e \u0915\u093e \u092c\u0948\u0932\u0947\u0902\u0938 \u0916\u0924\u094d\u092e \u0939\u094b \u0917\u092f\u093e \u0939\u0948\u0964',
    connection: 'AI \u0938\u0947\u0935\u093e \u0938\u0947 \u0938\u0902\u092a\u0930\u094d\u0915 \u0928\u0939\u0940\u0902 \u0939\u094b \u0930\u0939\u093e \u0939\u0948\u0964 \u0907\u0902\u091f\u0930\u0928\u0947\u091f \u091c\u093e\u0901\u091a\u093f\u090f\u0964',
    off: '\u0932\u093e\u0907\u0935 \u092c\u0902\u0926 \u0939\u0948\u0964',
    onScreen: '\u091c\u0935\u093e\u092c \u0938\u094d\u0915\u094d\u0930\u0940\u0928 \u092a\u0930 \u0939\u0948\u0964',
  },
  ne: {
    stopped: '\u0939\u0941\u0928\u094d\u091b, \u0930\u094b\u0915\u0947\u0901\u0964',
    failed: '\u0924\u094d\u092f\u094b \u0939\u0941\u0928 \u0938\u0915\u0947\u0928\u0964 \u0935\u093f\u0935\u0930\u0923 \u0938\u094d\u0915\u094d\u0930\u093f\u0928\u092e\u093e \u091b\u0964',
    approval: '\u092e\u0932\u093e\u0908 \u0924\u092a\u093e\u0908\u0902\u0915\u094b \u0905\u0928\u0941\u092e\u0924\u093f \u091a\u093e\u0939\u093f\u0928\u094d\u091b\u0964 \u0915\u0943\u092a\u092f\u093e \u0938\u094d\u0915\u094d\u0930\u093f\u0928 \u0939\u0947\u0930\u094d\u0928\u0941\u0939\u094b\u0938\u094d\u0964',
    notHeard: '\u092e\u0948\u0932\u0947 \u092c\u0941\u091d\u094d\u0928 \u0938\u0915\u093f\u0928\u0901\u0964 \u0915\u0943\u092a\u092f\u093e \u092b\u0947\u0930\u093f \u092d\u0928\u094d\u0928\u0941\u0939\u094b\u0938\u094d\u0964',
    notSent: '\u0924\u094d\u092f\u094b \u092a\u0920\u093e\u0909\u0928 \u0938\u0915\u093f\u0928\u0901\u0964 \u0915\u0943\u092a\u092f\u093e \u092b\u0947\u0930\u093f \u092d\u0928\u094d\u0928\u0941\u0939\u094b\u0938\u094d\u0964',
    yes: '\u0939\u091c\u0941\u0930?',
    working: '\u0917\u0930\u094d\u0926\u0948 \u091b\u0941\u0964',
    credit: 'AI \u0938\u0947\u0935\u093e\u0915\u094b \u092c\u094d\u092f\u093e\u0932\u0947\u0928\u094d\u0938 \u0938\u0915\u093f\u092f\u094b\u0964',
    connection: 'AI \u0938\u0947\u0935\u093e\u0938\u0901\u0917 \u0938\u092e\u094d\u092a\u0930\u094d\u0915 \u0939\u0941\u0928 \u0938\u0915\u0947\u0928\u0964 \u0907\u0928\u094d\u091f\u0930\u0928\u0947\u091f \u091c\u093e\u0901\u091a\u094d\u0928\u0941\u0939\u094b\u0938\u094d\u0964',
    off: '\u0932\u093e\u0907\u092d \u092c\u0928\u094d\u0926 \u092d\u092f\u094b\u0964',
    onScreen: '\u091c\u0935\u093e\u092b \u0938\u094d\u0915\u094d\u0930\u093f\u0928\u092e\u093e \u091b\u0964',
  },
}

/** What a voice may say in place of a reply it cannot read, in every language. */
export const ON_SCREEN_PHRASES: readonly string[] = Object.values(PHRASES).map(phrases => phrases.onScreen)

/**
 * Word a phrase in the person's language.
 * @param phrase - what to say.
 * @param language - language of the person's last speech; anything but Hindi and Nepali gives English.
 * @returns the sentence.
 */
export function livePhrase(phrase: LivePhrase, language: string | undefined): string {
  const code = language?.toLowerCase().slice(0, 2)
  return PHRASES[code === 'hi' || code === 'ne' ? code : 'en'][phrase]
}
