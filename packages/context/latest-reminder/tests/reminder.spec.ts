import { describe, expect, it } from 'vitest'
import { REMINDER_LANGUAGES, reminderLanguage, renderReminder } from '../src/reminder.ts'

/** 2026-11-23 is a Monday; each later day adds 24 hours. */
const MONDAY = Date.parse('2026-11-23T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

describe('reminderLanguage', () => {
  it('selects English for every locale', () => {
    expect(reminderLanguage('zh-Hans-SG')).toBe('en')
    expect(reminderLanguage('pt-BR')).toBe('en')
    expect(reminderLanguage('en-US')).toBe('en')
    expect(reminderLanguage('ko-KR')).toBe('en')
  })
})

describe('renderReminder', () => {
  it('writes the date, weekday, empty location, platform, and language in order', () => {
    expect(renderReminder(MONDAY + 2 * DAY_MS, 'UTC', 'en')).toBe('2026-11-25,Wednesday,,Web,English')
  })

  it('reports the date of the given zone on both sides of midnight', () => {
    const instant = Date.parse('2026-12-31T16:30:00.000Z')
    expect(renderReminder(instant, 'Asia/Shanghai', 'en')).toBe('2027-01-01,Friday,,Web,English')
    expect(renderReminder(instant, 'America/New_York', 'en')).toBe('2026-12-31,Thursday,,Web,English')
  })

  it('names every weekday in every language the way the chat application does', () => {
    const week = (language: typeof REMINDER_LANGUAGES[number]): string[] => Array.from({ length: 7 }, (_value, day) =>
      renderReminder(MONDAY + day * DAY_MS, 'UTC', language).split(',').slice(1).join(','))
    expect(Object.fromEntries(REMINDER_LANGUAGES.map(language => [language, week(language)]))).toEqual({
      en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => `${day},,Web,English`),
    })
  })

  it('refuses a zone the platform does not know', () => {
    expect(() => renderReminder(MONDAY, 'Mars/Olympus', 'en')).toThrow(RangeError)
  })
})
