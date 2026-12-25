import { describe, expect, it } from 'vitest'
import { dateOrder, findField, formFields, isChosen, isoDate, isOn, shows, tellsDateOrder, wantsOn } from '../src/fill.ts'

/** The dialog of a WinForms program, as UI Automation gives it. */
const WINDOWS_DIALOG = `[1] Window "Add entry" @(762,526)
  [2] Text "Item" @(592,390)
  [3] Edit "Item" = "Glue sticks" @(810,388) (focused)
  [4] Text "Kind" @(592,444)
  [5] ComboBox "Kind" @(810,442) (collapsed)
    [6] List "Kind"
      [7] ListItem "Sale"
  [12] Text "Date" @(592,496)
  [13] Pane "Date" = "12/25/2026" @(810,494)
  [15] Spinner "Amount" @(810,546)
  [19] CheckBox "Paid" @(810,601) (unchecked)
  [20] Button "Add" @(795,654)`

/** A GTK form whose entries have no name of their own. */
const GTK_FORM = `[1] Text "Full name:" @(10,10)
[2] Edit @(90,10)
[3] Text "Mode" @(10,40)
[4] RadioButton "Online" @(90,40) (checked)
[5] RadioButton "Classroom" @(160,40) (unchecked)
[6] Text "Notes" @(10,70)
[7] Edit @(90,70)`

describe('the fields of a form', () => {
  it('finds what takes a value, with its kind', () => {
    expect(formFields(WINDOWS_DIALOG).map(({ index, kind, name }) => `${String(index)} ${kind} ${name}`))
      .toEqual(['3 text Item', '5 choice Kind', '13 date Date', '15 number Amount', '19 check Paid'])
    expect(formFields(GTK_FORM).map(({ index, kind, name }) => `${String(index)} ${kind} ${name}`))
      .toEqual(['2 text Full name:', '4 radio Online', '5 radio Classroom', '7 text Notes'])
  })

  it('reads labels by where they are, since some toolkits list them after their fields', () => {
    const reversed = `[3] CheckBox "Paid" @(991,554) (unchecked)
[4] Spinner = "0" @(991,518)
[5] Text "Amount" @(870,518)
[6] Edit = "2026-12-25" @(991,478)
[7] Text "Date" @(860,478)
[8] ComboBox @(991,438)
[12] Text "Kind" @(860,438)
[15] Edit @(991,398)
[16] Text "Item" @(860,398)`
    expect(formFields(reversed).map(({ index, kind, name }) => `${String(index)} ${kind} ${name}`))
      .toEqual(['3 check Paid', '4 number Amount', '6 date Date', '8 choice Kind', '15 text Item'])
  })

  it('matches a name as a person says it, and an option by its value', () => {
    const fields = formFields(GTK_FORM)
    expect(findField(fields, 'full name', 'Asha')?.index).toBe(2)
    expect(findField(fields, 'Mode', 'Classroom')?.index).toBe(5)
    expect(findField(fields, 'Phone', '1')).toBeUndefined()
  })

  it('tells whether a field shows what was wanted, or that it does not tell', () => {
    const [item, kind, date, amount, paid] = formFields(WINDOWS_DIALOG) as [never, never, never, never, never]
    expect(shows(item, 'glue  sticks')).toBe(true)
    expect(shows(item, 'Paper')).toBe(false)
    expect(shows(kind, 'Refund')).toBeUndefined()
    expect(isChosen(WINDOWS_DIALOG, kind, 'Sale')).toBeUndefined()
    expect(isChosen(WINDOWS_DIALOG.replace('"Sale"', '"Sale" (selected)'), kind, 'sale')).toBe(true)
    expect(isChosen(WINDOWS_DIALOG.replace('"Sale"', '"Sale" (selected)'), kind, 'Refund')).toBe(false)
    expect(shows(date, '2026-12-25')).toBe(true)
    expect(shows(date, '2026-12-23')).toBe(false)
    expect(shows(amount, '365')).toBeUndefined()
    expect(shows(paid, 'yes')).toBe(false)
    expect(shows(paid, 'no')).toBe(true)
    expect(isOn(paid)).toBe(false)
    expect(wantsOn({ name: 'Classroom', kind: 'radio' }, 'classroom')).toBe(true)
    expect(isoDate('2027-01-15')).toEqual([2027, 1, 15])
    expect(isoDate('15/01/2027')).toBeUndefined()
    expect(dateOrder('12/25/2026')).toEqual([1, 2, 0])
    expect(dateOrder('25.12.2026')).toEqual([2, 1, 0])
    expect(dateOrder('2026-12-25')).toEqual([0, 1, 2])
  })
})

it('takes the text box inside a drop-down list that shows nothing itself as the field', () => {
  // Find and Replace of Mousepad (GTK 3), as AT-SPI gives it.
  const fields = formFields(`[3] Text "Search for:" @(787,351)
[4] ComboBox @(1018,351)
  [7] Edit @(1003,351) (focused)
[8] Text "Replace with:" @(787,385)
[9] ComboBox @(1018,385)
  [12] Edit @(1003,385)
[13] Text "Search direction:" @(787,419)
[14] ComboBox = "Down" @(886,419)
[18] CheckBox "Wrap around" @(986,419) (checked)`)
  expect(findField(fields, 'Search for:', 'colour')?.index).toBe(7)
  expect(findField(fields, 'Replace with', 'color')?.index).toBe(12)
  expect(findField(fields, 'Search direction', 'Up')?.index).toBe(14)
})

it('does not call a right value wrong because of how it is read back', () => {
  const [password, title, long] = formFields(`[1] Edit "Password" = "\u2022\u2022\u2022\u2022"
[2] Edit "Title" = "say 'hi'"
[3] Edit "Notes" = "${'a'.repeat(900)} ... ${'z'.repeat(900)}"`)
  if (password === undefined || title === undefined || long === undefined) throw new Error('fields missing')
  expect(shows(password, 'open sesame')).toBeUndefined()
  expect(shows(title, 'say "hi"')).toBe(true)
  expect(shows(title, 'say "ho"')).toBe(false)
  expect(shows(long, `${'a'.repeat(1500)}${'z'.repeat(1500)}`)).toBe(true)
})

it('knows when a date does not tell whether the day comes first', () => {
  expect(tellsDateOrder('05/04/2026')).toBe(false)
  expect(tellsDateOrder('28/04/2026')).toBe(true)
  expect(tellsDateOrder('2026-04-05')).toBe(true)
})
