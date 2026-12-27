/**
 * The desktop calls that the steps of a lesson spell out. An agent repeats a lesson call by call, so calls between which
 * nothing has to be decided are joined into one `desktop_sequence`. Every doubt leaves the steps as they were written.
 * @module @hackdevcode/dsh-memory-store/calls
 */

type Json = Readonly<Record<string, unknown>>

/** One step of a `desktop_sequence`. */
type SequenceStep = Json & { readonly action: string }

/** A call as a lesson spells it out, with the words before it. */
interface WrittenCall {
  readonly lead: string
  readonly tool: string
  readonly args: Json
}

/** A call that may be joined with its neighbours. */
interface JoinableCall {
  /** Position of the lesson step it stands in. */
  readonly source: number
  readonly written: WrittenCall
  /** What the joined call says about it; empty for a call that only looks. */
  readonly lead: string
  readonly steps: readonly SequenceStep[]
  /** Whether what came before must be seen first, and whether its own outcome must be. */
  readonly seenBefore: boolean
  readonly seenAfter: boolean
  /** Whether it sends what it typed, which goes only into a window that was just opened for it. */
  readonly sends: boolean
}

/** Neighbouring calls that become one; `steps` is what the one call holds, `before` the group without its last call. */
interface Group {
  readonly before?: Group
  readonly calls: readonly JoinableCall[]
  readonly steps: readonly SequenceStep[]
}

/** Most steps `desktop_sequence` takes. */
const SEQUENCE_STEPS = 30
/** Longest text before a call that still is only a lead-in. */
const LEAD_CHARS = 200
/** Words of a condition, an alternative, a warning or something to read off the screen: the agent has to decide there. */
const UNSURE = new RegExp([
  String.raw`[{}]|\w_\w|\w+n['\u2019]t\b`,
  String.raw`\b(?:if|unless|when|whether|while|otherwise|else|or|until|again|instead|except|only|not|no|never|may|might|could|optional(?:ly)?`
  + String.raw`|depend\w*|ambiguous|disambiguat\w*|fail\w*|errors?|each|every|repeat\w*|twice|times|any|some\w*|correct|intended|appropriate`
  + String.raw`|match\w*|choose|pick|locate|find(?! and replace)|identify|verif\w*|check|ask|compare|results?|outputs?|answers?|display\w*|shown|shows`
  + String.raw`|careful\w*|warning|avoid\w*|skip\w*|wrong\w*|cannot|nothing|none|neither|nor|rather|but|case|needed`
  + String.raw`|decide|inspect|review|sure|note|before|scroll\w*|bash|shell|pwsh)\b`,
].join('|'), 'iu')
/** Words before a call that only looks at a window; words that say what to read there are part of the lesson. */
const LOOKING = /^(?:list|read|look(?: at)?)(?:(?:(?!\b(?:in|from|of|on)\b).)*\b(?:(?:window|dialog|form|page|control|menu)s?|it))?$/iu
/** Step fields that mean the same in every run; an index, a handle or a coordinate is none of them. */
const LASTING_FIELDS: ReadonlySet<string> = new Set([
  'action', 'app', 'keys', 'text', 'target', 'title', 'then_read', 'gone', 'stable', 'quiet_ms', 'timeout_ms', 'element_action', 'name',
  'role', 'value', 'modifiers', 'paste', 'ms', 'fields', 'submit', 'expect', 'optional',
])
const JOINED_ACTIONS: ReadonlySet<string> = new Set([
  'launch', 'open', 'keys', 'type', 'wait', 'read', 'element', 'fill', 'focus', 'close', 'sleep',
])
/** Placeholders for what changes with every run, and for what only an earlier look tells. */
const PASSING = /<[^<>]*\b(?:index|handle|id|coordinates?|x|y)\b[^<>]*>/iu
const LOOKED_UP = new RegExp(
  String.raw`<[^<>]*\b(?:results?|outputs?|answers?|shown|displayed|printed|listed|found|returned|read|seen|current|actual|computed|calculated`
  + String.raw`|codes?|totals?|numbers?|from)\b[^<>]*>`, 'iu')
/** Controls that delete, send, overwrite or confirm. */
const RISKY_CONTROL = new RegExp(
  String.raw`\b(?:delete|remove|erase|trash|empty|discard|don['\u2019]t|send|post|publish|submit|share|reply|pay|buy|order|purchase|transfer|confirm`
  + String.raw`|yes|no|ok|okay|continue|proceed|overwrite|agree|accept|approve|reject|allow|block|install|uninstall|format|reset|apply|clear|wipe`
  + String.raw`|destroy|revoke|deactivate|print|upload|donate|(?:un)?subscribe|invite|restart|reboot|shut ?down|power off|log ?out|sign ?out)\b|^replace(?: all)?$`, 'iu')
/** The words above are English; what a name in another script does is not known. */
const OTHER_SCRIPT = /[^\P{L}a-zA-Z]/u
/** Saving may ask whether to replace a file, a question that must be seen. */
const SAVING_CONTROL = /^(?:save|export|extract)(?: all)?$/iu
/** Keys that delete, send or close, press the control in focus, or answer a question by its letter. */
const RISKY_KEYS = new RegExp(
  String.raw`^(?:(?:[a-z]+\+)*(?:delete|del|space)|(?:[a-z]+\+)+(?:enter|return|d|backspace)|(?:alt|option)\+(?:[a-z]|f4)`
  + String.raw`|(?:ctrl|control|cmd)\+(?:shift\+)?[wq]|[a-z])$`, 'iu')
const ENTER = /^(?:enter|return)$/iu
/** Keys after which the window in front is still the same. */
const STAYING_KEYS = /^(?:(?:ctrl|cmd)\+[acvxyzl]|(?:shift\+)?(?:tab|home|end|left|right|up|down)|backspace)$/iu
/** Control names that a window and the dialog it opened may both have. */
const COMMON_CONTROL = new RegExp(
  String.raw`^(?:save(?: as)?|close|cancel|open|add|new|create|search|back|next|done|finish|edit|file|view|help|menu|more|options|settings`
  + String.raw`|replace|rename|name|path|location|folder|text)\W*$|<`, 'iu')
const CLOSING_CONTROL = /^(?:close|quit|exit)\b/iu
/** Gives the window the moment that the round trip between two calls gave it; a window that never rests does not stop the call. */
const SETTLE: SequenceStep = { action: 'wait', stable: true, timeout_ms: 3_000, optional: true }

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Where the object that starts at a position ends, or -1 when it is cut off. */
function objectEnd(text: string, start: number): number {
  let depth = 0, quoted = false
  for (let at = start; at < text.length; at++) {
    const char = text[at]
    if (quoted) {
      if (char === '\\') at++
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return at + 1
  }
  return -1
}

/** The desktop calls of a lesson step with the words around them, or undefined when one cannot be read whole. */
function writtenCalls(step: string): { calls: WrittenCall[]; rest: string } | undefined {
  const calls: WrittenCall[] = []
  let from = 0
  for (;;) {
    const found = /\b(desktop_\w+)\s*(?=\{)/u.exec(step.slice(from))
    if (found === null) return { calls, rest: step.slice(from) }
    const start = from + found.index + found[0].length, end = objectEnd(step, start)
    if (end < 0) return undefined
    let args: unknown
    try {
      args = JSON.parse(step.slice(start, end))
    } catch (_notJson) {
      // A call that cannot be read is left as it was written.
      return undefined
    }
    if (!isObject(args)) return undefined
    calls.push({ lead: step.slice(from, from + found.index), tool: found[1] ?? '', args })
    from = end
  }
}

function sequenceSteps({ args }: WrittenCall): SequenceStep[] | undefined {
  const { steps, ...others } = args
  if (!Array.isArray(steps) || steps.length === 0 || Object.keys(others).length > 0) return undefined
  const read = steps.filter((step): step is SequenceStep => isObject(step) && typeof step['action'] === 'string')
  return read.length === steps.length ? read : undefined
}

/** What a step of `desktop_sequence` can do. */
const STEP_ACTIONS: ReadonlySet<string> = new Set([
  'launch', 'open', 'keys', 'type', 'wait', 'read', 'screenshot', 'ocr', 'element', 'fill', 'focus', 'minimize', 'maximize',
  'restore', 'close', 'move', 'click', 'drag', 'scroll', 'sleep', 'reserve', 'release',
])

/**
 * A lesson step without the actions that a model made up: one of them makes a whole `desktop_sequence` fail when it is
 * copied. Other calls and plain words stay exactly as they were written.
 * @param step - the lesson step.
 * @returns the step, empty when nothing else was in it.
 */
export function withoutMadeUp(step: string): string {
  const read = writtenCalls(step)
  if (read === undefined) return step
  const parts = read.calls.map((call) => {
    const { steps } = call.args
    if (call.tool !== 'desktop_sequence' || !Array.isArray(steps)) return callText(call)
    const kept: unknown[] = steps.filter(one => !isObject(one) || typeof one['action'] !== 'string' || STEP_ACTIONS.has(one['action']))
    if (kept.length === steps.length) return callText(call)
    return kept.length === 0 ? '' : callText({ ...call, args: { ...call.args, steps: kept } })
  })
  // Written again only when something went, so that every other step stays as it is, to the letter.
  if (parts.every((part, index) => part === callText(read.calls[index] as WrittenCall))) return step
  return parts.every(part => part === '') ? '' : `${parts.join('')}${read.rest}`.trim()
}

/** What a call does as steps of a sequence, or undefined for one that has no such steps. */
function asSteps(call: WrittenCall): SequenceStep[] | undefined {
  const { tool, args } = call
  const { action, ...rest } = args
  switch (tool) {
    case 'desktop_sequence': return sequenceSteps(call)
    case 'desktop_open': return [{ ...args, action: 'open' }]
    case 'desktop_element': return [{ ...rest, action: 'element', element_action: action }]
    case 'desktop_fill': return [{ ...args, action: 'fill' }]
    case 'desktop_keys': return [{ ...args, action: 'keys' }]
    case 'desktop_type': return [{ ...args, action: 'type' }]
    case 'desktop_window':
      if (action === 'list') return Object.keys(rest).length === 0 ? [{ action: 'read' }] : undefined
      return action === 'close' || action === 'wait' || action === 'focus' || action === 'read' ? [{ ...rest, action }] : undefined
    default: return undefined
  }
}

function field(step: SequenceStep | undefined, key: string): string | undefined {
  const value = step?.[key]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Whether a step does the same in every run: it goes by names and titles and lacks nothing it needs. */
function isLasting(step: SequenceStep): boolean {
  if (!JOINED_ACTIONS.has(step.action) || Object.keys(step).some(key => !LASTING_FIELDS.has(key))) return false
  if (PASSING.test(JSON.stringify(step))) return false
  switch (step.action) {
    case 'element': return field(step, 'name') !== undefined && field(step, 'element_action') !== undefined && step['element_action'] !== 'find'
    case 'launch': return field(step, 'app') !== undefined
    // The answer about a web address sends the agent on to the browser tools.
    case 'open': return (field(step, 'app') ?? field(step, 'target')) !== undefined && !/^\s*https?:/iu.test(field(step, 'target') ?? '')
    case 'keys': return field(step, 'keys') !== undefined
    case 'type': return field(step, 'text') !== undefined
    case 'fill': return Array.isArray(step['fields']) && step['fields'].length > 0
    case 'focus': case 'close': return field(step, 'title') !== undefined
    default: return true
  }
}

const opens = (step: SequenceStep | undefined): boolean => step?.action === 'open' || step?.action === 'launch'
const closes = (step: SequenceStep): boolean =>
  step.action === 'close' || (step.action === 'element' && CLOSING_CONTROL.test(field(step, 'name') ?? ''))
const chords = (step: SequenceStep): string[] => step.action === 'keys' ? (field(step, 'keys') ?? '').trim().split(/\s+/u) : []
/** Whether the agent sees something of a window in the result of a call. */
const looks = (steps: readonly SequenceStep[]): boolean => steps.some(step => step.action === 'read' || step['then_read'] === true || opens(step))
const isList = ({ written: { tool, args } }: JoinableCall): boolean => tool === 'desktop_window' && args['action'] === 'list'

/** What must be seen around a call: nothing is deleted, sent or confirmed on what a joined call only assumes. */
function mustBeSeen(steps: readonly SequenceStep[]): Pick<JoinableCall, 'seenBefore' | 'seenAfter' | 'sends'> {
  let typed = false, before = false, after = false, sends = false
  for (const step of steps) {
    const pressed = [step.action === 'element' ? field(step, 'name') ?? '' : '', field(step, 'submit') ?? '']
    const risky = pressed.some(name => RISKY_CONTROL.test(name) || OTHER_SCRIPT.test(name))
    if (risky || chords(step).some(chord => RISKY_KEYS.test(chord))) before = true
    if (chords(step).some(chord => ENTER.test(chord))) {
      // The lesson itself sent what it had just typed.
      if (typed) sends = true
      else before = true
      after = true
    }
    if (step.action === 'type') {
      typed = true
      if (/\n/u.test(field(step, 'text') ?? '')) {
        sends = true
        after = true
      }
    }
    if (closes(step) || pressed.some(name => SAVING_CONTROL.test(name.trim()))) after = true
  }
  return { seenBefore: before, seenAfter: before || after, sends }
}

/** The calls of a lesson step that may be joined; undefined when the agent has to think somewhere in it. */
function joinableCalls(step: string, source: number): JoinableCall[] | undefined {
  const written = writtenCalls(step)
  if (written === undefined || written.calls.length === 0 || !/^[\s.;,`]*$/u.test(written.rest)) return undefined
  const calls: JoinableCall[] = []
  for (const call of written.calls) {
    const lead = call.lead.replace(/^[\s.;,`]+/u, '').replace(/^(?:(?:and|then)\s+)+/iu, '')
      .replace(/[\s.;,:`]+$/u, '').replace(/\s+(?:with|using|by|via)$/iu, '')
    const steps = asSteps(call)
    if (steps === undefined || !steps.every(isLasting) || lead.length > LEAD_CHARS || UNSURE.test(lead)) return undefined
    const onlyLooks = steps.every(one => one.action === 'read')
    if (onlyLooks && lead !== '' && !LOOKING.test(lead)) return undefined
    calls.push({ source, written: call, lead: onlyLooks ? '' : lead, steps, ...mustBeSeen(steps) })
  }
  return calls
}

/** The window that the steps last named, in lower case; undefined after something else was opened. */
function windowAfter(steps: readonly SequenceStep[]): string | undefined {
  let title: string | undefined
  for (const step of steps) {
    if (opens(step) || step['gone'] === true) title = undefined
    else if (step['optional'] !== true) title = field(step, 'title')?.trim().toLowerCase() ?? title
  }
  return title
}

/** Whether a step only passes time, whatever window is in front. */
const pauses = (step: SequenceStep): boolean => step.action === 'sleep' || (step.action === 'wait' && field(step, 'title') === undefined)

/** Whether it is sure which window is in front after the steps, so input that names none can follow. */
function frontIsKnown(steps: readonly SequenceStep[]): boolean {
  const last = steps.findLast(step => !pauses(step))
  if (last === undefined || last['optional'] === true) return false
  switch (last.action) {
    case 'wait': return last['gone'] !== true
    case 'focus': return true
    case 'type': return !/\n/u.test(field(last, 'text') ?? '')
    case 'fill': return last['submit'] === undefined
    case 'keys': return chords(last).every(chord => STAYING_KEYS.test(chord))
    case 'element': return last['element_action'] === 'set_value'
    default: return false
  }
}

/** The steps of two calls in one, or undefined when something has to be looked at between them. */
function joinSteps(before: readonly SequenceStep[], next: readonly SequenceStep[]): SequenceStep[] | undefined {
  const done = [...before], reads: SequenceStep[] = []
  while (done.at(-1)?.action === 'read') reads.unshift(...done.splice(-1))
  if (done.at(-1) === SETTLE) done.pop()
  for (const read of reads) {
    const title = field(read, 'title')
    // Reading a window also waited for it.
    if (title !== undefined && read['optional'] !== true && title.trim().toLowerCase() !== windowAfter(done)) done.push({ action: 'wait', title })
  }
  const last = done.at(-1)
  if (last?.['then_read'] === true) {
    const { then_read: _shown, ...step } = last
    done.splice(-1, 1, { ...step, action: last.action })
  }
  const first = next.find(step => !pauses(step))
  if (first !== undefined) {
    // What was read before another app starts or a window closes may be what the task is about.
    if ((reads.length > 0 || last?.['then_read'] === true) && (opens(first) || closes(first))) return undefined
    const title = field(first, 'title')
    if (title !== undefined) {
      // An optional step is for a window that may not come.
      if (first.action !== 'wait' && first['optional'] !== true && title.trim().toLowerCase() !== windowAfter(done)) done.push({ action: 'wait', title })
    } else if (['element', 'fill', 'keys', 'type'].includes(first.action) && !frontIsKnown(done)) {
      if (first.action !== 'element') return undefined
      const opened = done.findLast(step => !pauses(step))
      if (opens(opened)) {
        const app = field(opened, 'app')
        if (app === undefined || app.includes('<') || opened?.['target'] !== undefined) return undefined
        done.push({ action: 'wait', title: app })
      } else if (COMMON_CONTROL.test(field(first, 'name') ?? '')) return undefined
    }
  }
  const paused = (step: SequenceStep | undefined): boolean => step === undefined || step.action === 'wait' || step.action === 'sleep'
  if (!paused(done.at(-1)) && !paused(next[0])) done.push(SETTLE)
  return [...done, ...next]
}

/** The steps of a joined call with a look at the end. */
function endWithLook(steps: readonly SequenceStep[]): SequenceStep[] {
  const last = steps.at(-1)
  // What closing left behind is told anyway, and the window in front afterwards may be another program's.
  if (last === undefined || last.action === 'read' || last['then_read'] === true || closes(last)) return [...steps]
  return ['keys', 'type', 'element', 'fill'].includes(last.action)
    ? [...steps.slice(0, -1), { ...last, then_read: true }]
    : [...steps, { action: 'read', optional: true }]
}

function written(lead: string, steps: readonly SequenceStep[]): string {
  return `${lead === '' ? '' : `${lead}: `}desktop_sequence ${JSON.stringify({ steps })}`
}

function groupText({ calls, steps }: Group): string {
  return written(calls.map(call => call.lead).filter(lead => lead !== '').join('; '), endWithLook(steps))
}

/** A group with one more call, or undefined when that must stay a call of its own. */
function withCall(group: Group, call: JoinableCall, maxChars: number): Group | undefined {
  if (call.seenBefore || group.calls.at(-1)?.seenAfter === true || LOOKED_UP.test(JSON.stringify(call.steps))) return undefined
  if (call.sends && group.steps.some(step => !opens(step) && !['wait', 'sleep', 'read', 'focus'].includes(step.action))) return undefined
  const steps = joinSteps(group.steps, call.steps)
  if (steps === undefined || endWithLook(steps).length > SEQUENCE_STEPS) return undefined
  const joined: Group = { before: group, calls: [...group.calls, call], steps }
  return groupText(joined).length > maxChars ? undefined : joined
}

/**
 * Join the desktop calls of neighbouring lesson steps between which nothing has to be decided. Lists and reads between
 * them go; a wait for each new window comes in, and one look stays at the end.
 * @param steps - the lesson's steps.
 * @param maxChars - most characters of a joined step.
 * @returns the steps, those that were not joined exactly as they were.
 */
export function joinCalls(steps: readonly string[], maxChars: number): string[] {
  const joined: (Group | string)[] = []
  // What an earlier look tells is needed up to the last step with a place for it.
  const needed = steps.findLastIndex(step => LOOKED_UP.test(step) || PASSING.test(step))
  for (const [source, step] of steps.entries()) {
    const calls = joinableCalls(step, source)
    if (calls === undefined) {
      joined.push(step)
      continue
    }
    for (const call of calls) {
      const last = joined.at(-1)
      const apart = last === undefined || typeof last === 'string' || (source <= needed && last.calls.some(one => looks(one.steps)))
      const longer = apart ? undefined : withCall(last, call, maxChars)
      if (longer === undefined) joined.push({ calls: [call], steps: call.steps })
      else joined.splice(-1, 1, longer)
    }
  }
  // A read at the end does not tell what a list does, so a list that nothing followed stays one.
  const groups = joined.flatMap((group): (Group | string)[] => {
    if (typeof group === 'string') return [group]
    const lists: Group[] = []
    let rest = group
    for (let last = rest.calls.at(-1); rest.before !== undefined && last !== undefined && isList(last); last = rest.calls.at(-1)) {
      lists.unshift({ calls: [last], steps: last.steps })
      rest = rest.before
    }
    return [rest, ...lists]
  })
  const taken = new Set(groups.flatMap(group => typeof group !== 'string' && group.calls.length > 1 ? group.calls.map(call => call.source) : []))
  const out: string[] = [], whole = new Set<number>()
  for (const group of groups) {
    const [first, second] = typeof group === 'string' ? [] : group.calls
    if (typeof group === 'string') out.push(group)
    else if (second !== undefined) out.push(groupText(group))
    else if (first !== undefined && taken.has(first.source)) out.push(callText(first.written))
    else if (first !== undefined && !whole.has(first.source)) {
      whole.add(first.source)
      out.push(steps[first.source] ?? '')
    }
  }
  return out
}

function callText({ lead, tool, args }: WrittenCall): string {
  return `${lead.replace(/^[\s.;,`]+/u, '')}${tool} ${JSON.stringify(args)}`
}

/**
 * Split a lesson step whose calls are too long between its calls and between the steps of a sequence.
 * @param step - the lesson step.
 * @param maxChars - most characters of one part.
 * @returns the parts, or undefined when the step cannot be split without cutting a call.
 */
export function splitCalls(step: string, maxChars: number): string[] | undefined {
  const read = writtenCalls(step)
  if (read === undefined || read.calls.length === 0) return undefined
  const parts: string[] = []
  for (const call of read.calls) {
    const text = callText(call)
    if (text.length <= maxChars) {
      parts.push(text)
      continue
    }
    const steps = call.tool === 'desktop_sequence' ? sequenceSteps(call) : undefined
    if (steps === undefined) return undefined
    let lead = call.lead.replace(/^[\s.;,`]+/u, '').replace(/[\s:`]+$/u, ''), open: SequenceStep[] = []
    for (const one of steps) {
      if (open.length > 0 && (open.length === SEQUENCE_STEPS || written(lead, [...open, one]).length > maxChars)) {
        parts.push(written(lead, open))
        lead = 'Go on'
        open = []
      }
      open.push(one)
    }
    parts.push(written(lead, open))
  }
  const rest = read.rest.trim()
  if (/[\p{L}\p{N}]/u.test(rest)) parts.push(rest.replace(/^[.;,`\s]+/u, ''))
  return parts.every(part => part.length <= maxChars) ? parts : undefined
}
