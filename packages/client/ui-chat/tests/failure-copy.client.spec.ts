/** Which localized copy each stable failure code receives. */
import { makeTranslate } from '@hackdevcode/dsh-client-test-runtime'
import { LLM_FAILURE_CODES } from '@hackdevcode/dsh-llm/src/error.ts'
import { describe, expect, it } from 'vitest'
import { FAILURE_RULES, failureCopy } from '../src/client/chat/failure-copy.ts'
import { en } from '../src/client/locale.ts'

const inChinese = makeTranslate(en)

/** Codes raised only while registering adapters, listing models, or signing in. */
const OUTSIDE_TURNS = [
  'DISCOVERY_FAILED', 'DISCOVERY_UNSUPPORTED', 'DUPLICATE_ADAPTER', 'DUPLICATE_DIRECTORY', 'DUPLICATE_DISCOVERY',
  'INVALID_ADAPTER', 'INVALID_CATALOG', 'INVALID_DIRECTORY', 'INVALID_DISCOVERY', 'NO_CREDENTIAL_STORE', 'NO_DISCOVERY',
  'REGISTRATION_DISPOSED', 'UNSTORABLE_PROVIDER_ID',
]

describe('failure copy', () => {
  it('classifies every built-in failure code as reaching a Turn or not', () => {
    const classified = [...FAILURE_RULES.keys(), ...OUTSIDE_TURNS]
    expect(Object.keys(LLM_FAILURE_CODES).filter(code => !classified.includes(code))).toEqual([])
    expect(OUTSIDE_TURNS.filter(code => FAILURE_RULES.has(code))).toEqual([])
  })

  it('states the cause and the next step', () => {
    expect(failureCopy('MISSING_CREDENTIAL', 'llm-deepseek: no API key', inChinese)).toEqual({
      cause: 'No API key is set',
      message: 'No API key is set. Add one in Settings → Models, or choose another available model.',
    })
    expect(failureCopy('RATE_LIMIT', '429 slow down', makeTranslate(en))).toEqual({
      cause: 'Too many requests',
      message: 'Too many requests. Wait a moment, then try again.',
      diagnostic: '429 slow down',
    })
  })

  it('points a signed-in user at the address, because the account sign-in is sent to one origin only', () => {
    expect(failureCopy('ACCOUNT_SIGN_IN_REQUIRED', 'Sign in to DeepSeek', inChinese)).toEqual({
      cause: 'Sign-in to a DeepSeek account is required',
      message: 'Sign-in to a DeepSeek account is required. Sign in and send again; if you are signed in, check the base URL.',
    })
  })

  it('keeps the HTTP status of an unclassified provider answer', () => {
    expect(failureCopy('HTTP_404', 'not here', inChinese)).toEqual({
      cause: 'The model service rejected the request (HTTP 404)',
      message: 'The model service rejected the request (HTTP 404). Check the base URL and model.',
      diagnostic: 'not here',
    })
  })

  it.each([undefined, 'PLUGIN_EXPLODED', 'constructor'])('reads code %s as an internal error with its diagnostic', (code) => {
    expect(failureCopy(code, 'plugin exploded', inChinese)).toEqual({
      cause: 'Hack Dev Code hit an internal error',
      message: 'Hack Dev Code hit an internal error. Send again; if it keeps happening, report it with the details.',
      diagnostic: 'plugin exploded',
    })
  })

  it.each(['AUTH', 'ACCOUNT_TOKEN_INVALID'])('never offers the text of a rejected credential for %s', (code) => {
    expect(failureCopy(code, 'bad key sk-secret', inChinese)).not.toHaveProperty('diagnostic')
  })

  it('omits an empty diagnostic', () => {
    expect(failureCopy('SERVER', '', inChinese)).not.toHaveProperty('diagnostic')
  })

  it.each(Object.entries({ en }))('fills the HTTP status and joins the next step in %s', (_locale, dictionary) => {
    const { cause, message } = failureCopy('HTTP_404', '', makeTranslate(dictionary))
    expect(cause).toContain('HTTP 404')
    expect(message).toContain(cause)
    expect(message).toContain(dictionary['message.failureAction.checkAddressAndModel'])
  })

  it.each(Object.entries({ en }))('never names the Continue button in %s', (_locale, dictionary) => {
    const t = makeTranslate(dictionary)
    expect([...FAILURE_RULES.keys()].filter(code => failureCopy(code, '', t).message.includes('\u25B6'))).toEqual([])
  })
})
