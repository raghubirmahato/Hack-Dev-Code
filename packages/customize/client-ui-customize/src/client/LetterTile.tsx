/** A round tile with the first letter of a name, so that a card is found at a glance in a long list. */

import css from './CustomizeSection.module.css'

/**
 * The tile; screen readers skip it, since the name follows.
 * @param props - the name.
 * @returns the element.
 */
export function LetterTile({ name }: { readonly name: string }) {
  return <span className={css.avatar} aria-hidden="true">{Array.from(name.trim())[0]?.toUpperCase() ?? '?'}</span>
}
