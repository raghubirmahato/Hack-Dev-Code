/** Copy owned by the Quote interaction plugin. */

/** Quote plugin dictionary namespace. */
export const NS = 'messageQuotes'
/** Supported Quote interaction copy keys. */
export type MessageQuotesKey = keyof typeof en

/** English dictionary. */
export const en: Record<MessageQuotesKey, string> = {
  'quote.add': 'Quote text',
}

/** Japanese dictionary. */
export const ja = {
  'quote.add': 'テキストを引用',
} satisfies Record<MessageQuotesKey, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'quote.add': 'Texte de citation',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'quote.add': 'Текст цитаты',
} satisfies Record<keyof typeof en, string>
