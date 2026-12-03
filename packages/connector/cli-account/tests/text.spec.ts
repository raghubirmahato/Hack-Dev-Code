/** A presenter writes each key in every language its dictionaries hold, with the values it passes filled in. */
import { expect, it } from 'vitest'
import { accountText } from '../src/text.ts'

const text = accountText({
  en: { status: 'Connected', signedIn: 'Signed in as {name} in {org}.' },
  zh: { status: 'Connected', signedIn: 'Signed in\u4e3a {org} \u7684 {name}\u3002' },
})

it('renders a key in every language', () => {
  expect(text('status')).toEqual({ en: 'Connected', zh: 'Connected' })
})

it('fills each placeholder with its value and leaves one without a value as written', () => {
  expect(text('signedIn', { name: 'Ada', org: 'Acme' })).toEqual({ en: 'Signed in as Ada in Acme.', zh: 'Signed in\u4e3a Acme \u7684 Ada\u3002' })
  expect(text('signedIn', { name: 'Ada' })).toEqual({ en: 'Signed in as Ada in {org}.', zh: 'Signed in\u4e3a {org} \u7684 Ada\u3002' })
})
