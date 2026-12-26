/**
 * What it takes to fill in a form by the names of its fields: finding the control that belongs to a label, telling what
 * a control shows, and judging whether it shows what was wanted.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/fill
 */

import { oneLine, parseControlLines, rankControlMatches, stripAccelerators, type ControlCandidate } from './match.ts'

/** How a control takes its value. */
export type FieldKind = 'text' | 'choice' | 'check' | 'radio' | 'number' | 'date'

/** One control of a form. */
export interface FormField extends ControlCandidate {
  readonly kind: FieldKind
}

const KINDS: Readonly<Record<string, FieldKind>> = {
  Edit: 'text', Document: 'text', PasswordEdit: 'text', ComboBox: 'choice', CheckBox: 'check', Switch: 'check', ToggleButton: 'check',
  RadioButton: 'radio', Spinner: 'number', Slider: 'number', Calendar: 'date', DateEditor: 'date',
}
/** What a field that shows a date looks like. */
const DATE = /^\D*(\d{1,4})[-/. ]+(\d{1,2})[-/. ]+(\d{1,4})\D*$/u
const YES = /^(?:yes|true|on|checked|1|x)$/iu

/** The centre of a control on screen, as its line gives it. */
function placeOf(control: ControlCandidate): { readonly x: number; readonly y: number } | undefined {
  const at = /@\((-?\d+),(-?\d+)\)/u.exec(control.rawLine)
  return at === null ? undefined : { x: Number(at[1]), y: Number(at[2]) }
}

/** The label a person would read for a control: the nearest one on its left in the same row, else the one just above. */
function labelBeside(
  control: ControlCandidate, labels: readonly { readonly name: string; readonly x: number; readonly y: number }[],
): string | undefined {
  const at = placeOf(control)
  if (at === undefined) return undefined
  const row = labels.filter(one => Math.abs(one.y - at.y) <= 12 && one.x < at.x).toSorted((a, b) => b.x - a.x)[0]
  return (row ?? labels.filter(one => one.y < at.y && at.y - one.y <= 60).toSorted((a, b) => b.y - a.y)[0])?.name
}

/**
 * The controls of a window that take a value. One without a name of its own gets that of the label before it.
 * @param text - the window's numbered controls.
 * @returns the fields in reading order.
 */
export function formFields(text: string): FormField[] {
  const fields: FormField[] = []
  const controls = parseControlLines(text.split('\n'))
  const labels = controls.flatMap((control) => {
    const at = placeOf(control)
    return control.role === 'Text' && control.name !== '' && at !== undefined ? [{ name: control.name, ...at }] : []
  })
  let label = ''
  for (const control of controls) {
    // Windows shows a date picker as a pane whose value is a date.
    const kind = KINDS[control.role] ?? (control.value !== undefined && DATE.test(control.value) && control.role !== 'Text' ? 'date' : undefined)
    if (kind === undefined) {
      if (control.role === 'Text' && control.name !== '') label = control.name
      continue
    }
    const name = control.name === '' ? labelBeside(control, labels) ?? label : control.name
    const dated = kind === 'text' && control.value !== undefined && DATE.test(control.value) && /\bdate\b/iu.test(name)
    fields.push({ ...control, kind: dated ? 'date' : kind, name })
    // An option names itself; the label still belongs to what follows it.
    if (kind !== 'radio') label = ''
  }
  return fields.filter((field, at) => !holdsItsText(field, fields[at + 1]))
}

/** Whether a drop-down list only frames the text box after it, into which a person types; both then have one label. */
function holdsItsText(field: FormField, next: FormField | undefined): boolean {
  if (field.kind !== 'choice' || field.value !== undefined || next?.kind !== 'text' || next.name !== field.name) return false
  const [outer, inner] = [placeOf(field), placeOf(next)]
  return outer !== undefined && inner !== undefined && Math.abs(outer.y - inner.y) <= 12
}

/**
 * The control a field name means.
 * @param fields - the form's fields.
 * @param name - the name as a person says it.
 * @param value - the wanted value, which names the option when the field is a group of radio buttons.
 * @param path - the {@link pathBox} of the window, which any usual name for it means when no field has that name.
 * @returns the control, or undefined when none or several fit.
 */
export function findField(fields: readonly FormField[], name: string, value: string, path?: FormField): FormField | undefined {
  const best = (among: readonly FormField[], wanted: string): FormField | undefined => {
    const ranked = rankControlMatches(among, wanted.replace(/[:*]\s*$/u, ''))
    const [first, second] = ranked
    // Two that fit equally well: which one is meant is not for a guess.
    if (first === undefined || second?.score === first.score) return undefined
    return among.find(field => field.index === first.candidate.index)
  }
  const unnamed = path !== undefined && namesPath(name) && rankControlMatches(fields, bare(name)).length === 0
  return best(fields, name) ?? best(fields.filter(field => field.kind === 'radio'), value) ?? (unnamed ? path : undefined)
}

/** A label without its accelerator and the colon or star at its end. */
function bare(label: string): string {
  return stripAccelerators(label).replace(/[\s:*]+$/u, '').trim()
}

/**
 * Whether a name is one that people use for the box of a file dialog that takes the path.
 * @param name - the name as given.
 * @returns true for "File name", "Name", "Path" and "Location".
 */
export function namesPath(name: string): boolean {
  return /^(?:file ?name|name|path|location)$/iu.test(bare(name))
}

/**
 * The box of a file dialog that takes the path: beside a GTK file chooser, or the "File name" box of a Windows dialog
 * that saves or opens.
 * @param text - the window's numbered controls.
 * @returns the box, or undefined in any other window and when several could be meant.
 */
export function pathBox(text: string): FormField | undefined {
  const controls = parseControlLines(text.split('\n'))
  const boxes = formFields(text).filter(field => field.role === 'Edit')
  let named: FormField[]
  if (controls.some(control => control.role === 'FileChooser')) {
    named = boxes.filter(field => namesPath(field.name))
    if (named.length === 0 && boxes.length === 1 && boxes[0]?.name === '') named = boxes
  } else if (controls.some(control => control.role === 'Button' && /^(?:save|open)$/iu.test(bare(control.name)))) {
    named = boxes.filter(field => /^file ?name$/iu.test(bare(field.name)))
  } else return undefined
  return named.length === 1 ? named[0] : undefined
}

/** Year, month and day of a date written with the year first, or undefined. */
export function isoDate(value: string): readonly [year: number, month: number, day: number] | undefined {
  const found = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/u.exec(value)
  if (found === null) return undefined
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])]
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? [year, month, day] : undefined
}

/**
 * The order in which a control shows year (0), month (1) and day (2), told from the date it shows now, else from the
 * language of the computer.
 * @param shown - the date shown now.
 * @returns the three parts in reading order.
 */
export function dateOrder(shown: string): readonly (0 | 1 | 2)[] {
  const [first = 0, second = 0] = shown.match(/\d+/gu)?.map(Number) ?? []
  if (first > 31) return [0, 1, 2]
  if (first > 12) return [2, 1, 0]
  if (second > 12) return [1, 2, 0]
  const order = new Intl.DateTimeFormat().formatToParts(new Date(0)).flatMap((part) => {
    if (part.type === 'year') return [0 as const]
    if (part.type === 'month') return [1 as const]
    return part.type === 'day' ? [2 as const] : []
  })
  return order.length === 3 ? order : [0, 1, 2]
}

/**
 * Whether a shown date tells by itself which of day and month comes first.
 * @param shown - the date shown.
 * @returns true when it does.
 */
export function tellsDateOrder(shown: string): boolean {
  const [first = 0, second = 0] = shown.match(/\d+/gu)?.map(Number) ?? []
  return first > 12 || second > 12
}

/** Whether a check box or option should be on for a value. */
export function wantsOn(field: Pick<FormField, 'name' | 'kind'>, value: string): boolean {
  return YES.test(value.trim()) || (field.kind === 'radio' && value.trim().toLowerCase() === field.name.trim().toLowerCase())
}

/** Whether a check box or option is on, as far as its line tells. */
export function isOn(field: Pick<FormField, 'rawLine'>): boolean | undefined {
  if (/\([^)]*\b(?:unchecked|not selected)\b[^)]*\)/u.test(field.rawLine)) return false
  return /\([^)]*\b(?:checked|selected|pressed)\b[^)]*\)/u.test(field.rawLine) ? true : undefined
}

/**
 * Whether the entry of a drop-down list is the one chosen, for lists that do not show their value.
 * @param text - the window's numbered controls.
 * @param field - the list.
 * @param value - the wanted entry.
 * @returns true or false, or undefined when no entry tells.
 */
export function isChosen(text: string, field: FormField, value: string): boolean | undefined {
  const next = formFields(text).find(other => other.index > field.index)?.index ?? Infinity
  const entries = parseControlLines(text.split('\n')).filter(entry => entry.index > field.index && entry.index < next && isOn(entry) === true)
  return entries.length === 0 ? undefined : entries.some(entry => entry.name.trim().toLowerCase() === value.trim().toLowerCase())
}

/**
 * Whether a field shows what was wanted.
 * @param field - the field as it is now.
 * @param value - the wanted value.
 * @returns true or false, or undefined when the control does not tell.
 */
export function shows(field: FormField, value: string): boolean | undefined {
  if (field.kind === 'check') return isOn(field) === undefined ? undefined : isOn(field) === wantsOn(field, value)
  if (field.kind === 'radio') return isOn(field) ?? (wantsOn(field, value) ? undefined : true)
  if (field.value === undefined) return undefined
  const date = field.kind === 'date' ? isoDate(value) : undefined
  if (date !== undefined) {
    const parts = field.value.match(/\d+/gu)?.map(Number) ?? []
    return date.every(part => parts.includes(part) || parts.includes(part % 100))
  }
  // A password box shows only marks.
  if (/^[*\u2022\u25cf\u2217\u00b7\u26ab]+$/u.test(field.value.trim()) && field.value.trim() !== value.trim()) return undefined
  // Windows are read with their double quotes written as single ones.
  const plain = (text: string): string => oneLine(text.normalize('NFC').replaceAll('"', '\'')).toLowerCase()
  if (field.kind === 'number') return Number(field.value.replace(/[^\d.-]/gu, '')) === Number(value.replace(/[^\d.-]/gu, ''))
  // A long value may be shown cut.
  const shown = plain(field.value)
  const [head = '', tail] = shown.split(' ... ')
  if (tail !== undefined && field.value.length >= 1_000) {
    // The cut may go through the number of a run of line breaks.
    return plain(value).startsWith(head) && plain(value).endsWith(tail.replace(/^x?\d+ /u, ''))
  }
  return shown === plain(value) || (shown.length >= 60 && plain(value).startsWith(shown.replace(/(?:\.\.\.|\u2026)$/u, '')))
}
