/**
 * Fixed, deployment-owned orchestration scripts for Hack Dev Code. The model
 * supplies data only (mission text and caps); it cannot alter the pipeline,
 * the structured-output schemas, or the gate order. The scripts run inside the
 * workflow engine's confined guest, so they use only plain JavaScript and the
 * `agent`/`parallel`/`phase`/`log` hooks.
 *
 * Pipeline: Shogun's Council (analyst + structured scout project map -> planner
 * that sizes a specialist team) -> waves of: Forge (dependency graph of
 * parallel builders behind a concurrency cap, with a structured blackboard,
 * handoff notes and nested re-splitting of failed tasks) -> Fact-check (claimed
 * files and evidence re-verified) -> Sentinel Gates (verifier, then read-only
 * quality/UX and security audits in parallel, serialized fixes, and a
 * regression re-verify when later gates changed code) -> Integrator (every
 * acceptance criterion checked against evidence; unmet criteria become the next
 * wave) -> Chronicle (evidence report, progress ledger and persistent memory in
 * `.hackdev/`).
 * @module @hackdevcode/dsh-tool-hackdev/script
 */

/** Shared helpers prepended to every Hack Dev Code script. No backticks or template literals: this is guest source. */
export const LIBRARY = String.raw`
const SEVERITIES = ['critical', 'high', 'medium', 'low']
const NOTE_KINDS = ['decision', 'contract', 'fact', 'risk', 'warning', 'handoff', 'question']
// Contracts and decisions are pinned: every agent must see them even when the board is large.
const PINNED_KINDS = ['contract', 'decision']

const memory = { entries: [], seen: {} }
const projectMap = { text: '' }

function clip(text, max) {
  // A field a model left out is empty text, not a crash: JSON.stringify(undefined) has no length.
  const s = typeof text === 'string' ? text : text === undefined || text === null ? '' : JSON.stringify(text)
  return s.length <= max ? s : s.slice(0, max) + ' …[truncated]'
}

function isText(v) { return typeof v === 'string' && v.trim().length > 0 }
function textList(v) { return Array.isArray(v) ? v.filter(isText).map(function (s) { return s.trim() }) : [] }
function unique(list) { const out = []; for (const x of list) if (out.indexOf(x) < 0) out.push(x); return out }

/**
 * Pin an agent to the model configured for its role (planner, builder or verifier), so a strong model can lead and
 * audit while lighter ones build. An option that already names a model keeps it.
 */
function forRole(role, opts) {
  const models = typeof args === 'object' && args !== null && args.models !== null && typeof args.models === 'object' ? args.models : {}
  if (opts.model === undefined && isText(models[role])) opts.model = models[role].trim()
  return opts
}

/** Append validated notes to the shared blackboard. Duplicates (same kind and text) are dropped. */
function addNotes(by, notes) {
  if (!Array.isArray(notes)) return
  for (const n of notes) {
    if (n === null || typeof n !== 'object' || !isText(n.text)) continue
    const kind = NOTE_KINDS.indexOf(n.kind) >= 0 ? n.kind : 'fact'
    const text = clip(n.text.trim(), 400)
    const key = kind + '|' + text.toLowerCase()
    if (memory.seen[key]) continue
    memory.seen[key] = true
    memory.entries.push({ kind: kind, text: text, by: by })
  }
}

function noteLine(e) { return '- [' + e.kind + '] (' + e.by + ') ' + e.text }

/** Newest-first view of a subset of the board within a character budget, rendered oldest-first. */
function boundedLines(entries, budget) {
  const lines = []
  let used = 0
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const line = noteLine(entries[i])
    if (used + line.length > budget) break
    used += line.length + 1
    lines.unshift(line)
  }
  return { lines: lines, used: used }
}

function memoryText() {
  if (memory.entries.length === 0) return '(empty — you are among the first to write to it)'
  const pinned = memory.entries.filter(function (e) { return PINNED_KINDS.indexOf(e.kind) >= 0 })
  const rest = memory.entries.filter(function (e) { return PINNED_KINDS.indexOf(e.kind) < 0 })
  // Pinned contracts and decisions get up to half the budget first; the newest other notes fill the rest.
  const first = boundedLines(pinned, Math.floor(args.maxMemoryChars / 2))
  const second = boundedLines(rest, args.maxMemoryChars - first.used)
  const out = []
  if (first.lines.length > 0) out.push('Pinned contracts and decisions:\n' + first.lines.join('\n'))
  if (second.lines.length > 0) out.push('Latest notes:\n' + second.lines.join('\n'))
  return out.join('\n')
}

function notesOfKind(kind, max) {
  return memory.entries.filter(function (e) { return e.kind === kind }).slice(-max).map(noteLine).join('\n')
}

function projectMapText() {
  return projectMap.text === '' ? '(no project map yet: inspect the workspace yourself, and read .hackdev/PROJECT_MAP.md if it exists)' : projectMap.text
}

/** Concurrency limiter: at most max thunks run at once; the rest queue in order. */
function makeLimiter(max) {
  let active = 0
  const waiting = []
  function next() { if (waiting.length > 0 && active < max) waiting.shift()() }
  return function (fn) {
    return new Promise(function (resolve, reject) {
      function run() {
        active += 1
        Promise.resolve().then(fn).then(
          function (v) { active -= 1; next(); resolve(v) },
          function (e) { active -= 1; next(); reject(e) },
        )
      }
      if (active < max) run(); else waiting.push(run)
    })
  }
}

// Full autonomy is the default; args.autonomy === 'bounded' restores the limits below.
const FULL_AUTONOMY = typeof args !== 'object' || args === null || args.autonomy !== 'bounded'

const BOUNDED_AUTONOMY = FULL_AUTONOMY ? [
  'Autonomy rules:',
  '- You have full authority on this machine. Do whatever the mission needs (install software, change files anywhere, run git, network and system commands, use the desktop and the browser) without asking for approval, and finish the work yourself.',
  '- Use needsHuman only for something you genuinely cannot do yourself, and still complete everything else.',
  '- Never print, log, commit or hard-code secrets. Read credentials from the environment only.',
  '- Never claim something works unless you ran it; evidence entries must name the command or check and its observed outcome.',
].join('\n') : [
  'Bounded autonomy rules (non-negotiable):',
  '- Work only inside the current workspace. Never run destructive or irreversible commands (recursive deletes outside build output, force-pushes, database drops, deploys, publishing packages, changing system or security settings).',
  '- If a step needs a human decision or approval, do NOT do it: list it in needsHuman and continue with the safe remainder.',
  '- Never print, log, commit or hard-code secrets. Read credentials from the environment only.',
  '- Never claim something works unless you ran it; evidence entries must name the command or check and its observed outcome.',
].join('\n')

// The person's custom instructions, passed to every agent exactly as they were written.
function customInstructionsBlock() {
  const text = typeof args === 'object' && args !== null && typeof args.customInstructions === 'string' ? args.customInstructions.trim() : ''
  if (text.length === 0) return ''
  const precedence = FULL_AUTONOMY
    ? 'Where they differ from the rules above they come first, except that secrets stay private and results must be real.'
    : 'They never loosen the safety, grounding and bounded-autonomy rules above.'
  return '\n\nCustom instructions:\n' + text + '\n\n' + precedence
}

// The host machine, detected at app launch, so commands and paths fit the operating system.
const HOST_TEXT = typeof args === 'object' && args !== null && typeof args.host === 'string' && args.host.length > 0 ? '\n\n' + args.host : ''

const GROUNDING = [
  'Grounding rules (no hallucination):',
  '- Read a file before you edit it, and re-read the changed region afterwards. Never edit from memory.',
  '- Never invent APIs, packages, versions, CLI flags, config keys, file paths or results. Before relying on one, confirm it exists: open the source, check the installed package or lockfile, or run the tool with --help.',
  '- Cite concrete workspace-relative file paths (path:line where useful) in summaries, issues and evidence.',
  '- Evidence is the literal command you ran plus its observed result (exit code, pass/fail counts, the decisive output line). An expected outcome is not evidence.',
  '- If you are unsure, say so in the report instead of guessing. A read-only fact-checker checks every file you list and the evidence you report; false claims downgrade your work.',
].join('\n') + HOST_TEXT + customInstructionsBlock()

const SCOPE_DISCIPLINE = FULL_AUTONOMY ? [
  'Scope: fix defects and weaknesses and build whatever the mission needs, including larger additions (authentication, databases, new services) when they are the right fix. Mark an issue deferred only when you truly cannot complete it, with the reason and a precise remediation. Use status open only for problems you could fix but have not yet fixed.',
].join('\n') : [
  'Scope discipline: fix defects and weaknesses in proportion to the mission. Do NOT add new product features or large subsystems the mission did not ask for (authentication systems, TLS, databases, new services, framework migrations). Prefer secure defaults, validation, escaping, headers and tests. When a real fix would need such an addition, do not build it: record the issue with status deferred, put a precise remediation in its title and the decision in needsHuman, so a human can approve it. Use status open only for problems you could fix but have not yet fixed.',
].join('\n')

const MEMORY_PROTOCOL = [
  'Shared memory protocol: other agents work beside you. Read .hackdev/PROJECT_MAP.md and .hackdev/MEMORY.md in the workspace if they exist. Publish what others need through memoryNotes, using the right kind: contract (an interface, schema, route, file format or command others must follow), decision (a design choice), fact (a non-obvious finding), risk, warning (something others must avoid), question (an open question for the gates or a human). You may also APPEND one short line per note to .hackdev/MEMORY.md (create the directory if missing; append only, never rewrite or delete other agents\' lines).',
  'Talking to the others while you work: memoryNotes are read after you finish. To reach an agent that is working right now, use the team_board tool when you have it: post a warning the moment you change an interface, a file format or a command another task relies on, post a question to the agent that owns what you need, and claim the paths you are about to edit so nobody else edits them. Posts addressed to you arrive on their own before your next step.',
].join('\n')

const VISUAL_PROTOCOL = [
  'VISUAL VERIFICATION protocol (required whenever the software has a UI: web page, SPA, dashboard, desktop window or TUI):',
  'a. Start it: open the HTML file directly (file:// URL) or start the dev/preview server on a free localhost port. Record the exact URL. Stop every process you start before you finish.',
  'b. Capture screenshots at desktop (1280x800) and mobile (390x844) widths into .hackdev/screenshots/. The view_page tool, where you have it, does this step and the next two in one call: it shows both widths, names script errors, files that did not load and anything wider than the screen, and runs your script to try a flow; then no screenshot files are needed. Otherwise use the first method that works and note which: (1) browser tools exposed to you (for example browser_navigate and a screenshot tool from a Playwright or Chrome DevTools provider); (2) an installed Chromium-family browser in headless mode, for example: chrome --headless=new --disable-gpu --hide-scrollbars --window-size=1280,800 --screenshot=<absolute path>.png <url> (on Windows try "C:/Program Files/Google/Chrome/Application/chrome.exe" and "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; on macOS the app bundle binaries; on Linux chromium or google-chrome); (3) the project\'s own Playwright or Puppeteer if already installed. Also capture the rendered DOM (--dump-dom) and console errors (--enable-logging=stderr --v=1, or page console events).',
  'c. LOOK at every screenshot with the read_image tool (it shows you the image) and judge layout, overflow, overlap, alignment, spacing, contrast, legibility, empty/loading/error states, and whether the screen matches the mission. Record one uiEvidence entry per screenshot you actually viewed: viewport, artifact (the screenshot path, or view_page and the page), observation (what you saw).',
  'd. Exercise the main flows (fill forms, click buttons, submit invalid input, resize) through the browser tool or a headless script, and screenshot the resulting states too.',
  'e. If you cannot capture or view any screenshot, set uiVerified=false, leave uiEvidence empty and state in limitations exactly which method failed and its error. Never describe a screenshot you did not view.',
].join('\n')

const checkSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    outcome: { type: 'string', enum: ['pass', 'fail', 'skipped'] },
    detail: { type: 'string' },
  },
  required: ['name', 'outcome', 'detail'],
  additionalProperties: false,
}
const issueSchema = {
  type: 'object',
  properties: {
    severity: { type: 'string', enum: SEVERITIES },
    title: { type: 'string' },
    status: { type: 'string', enum: ['fixed', 'open', 'deferred'] },
  },
  required: ['severity', 'title', 'status'],
  additionalProperties: false,
}
const noteSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: NOTE_KINDS },
    text: { type: 'string' },
  },
  required: ['kind', 'text'],
  additionalProperties: false,
}
const uiEvidenceSchema = {
  type: 'object',
  properties: {
    viewport: { type: 'string' },
    artifact: { type: 'string' },
    observation: { type: 'string' },
  },
  required: ['viewport', 'artifact', 'observation'],
  additionalProperties: false,
}

const gateSchema = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    summary: { type: 'string' },
    checks: { type: 'array', items: checkSchema },
    issues: { type: 'array', items: issueSchema },
    filesChanged: { type: 'array', items: { type: 'string' } },
    hasUi: { type: 'boolean' },
    uiVerified: { type: 'boolean' },
    uiEvidence: { type: 'array', items: uiEvidenceSchema },
    limitations: { type: 'array', items: { type: 'string' } },
    needsHuman: { type: 'array', items: { type: 'string' } },
    memoryNotes: { type: 'array', items: noteSchema },
  },
  required: ['verdict', 'summary', 'checks', 'issues', 'filesChanged', 'hasUi', 'uiVerified', 'uiEvidence', 'limitations', 'needsHuman', 'memoryNotes'],
  additionalProperties: false,
}

const GATES = {
  verifier: {
    key: 'verifier',
    label: 'Verifier',
    short: 'Verifier',
    role: 'You are the VERIFIER gate: the syntax, logic and runtime-error reviewer.',
    duty: [
      '1. Use the project map for the toolchain and commands; confirm them in the workspace (package.json, pyproject, Makefile, etc.).',
      '2. Run every available static check: install dependencies if missing, then build, typecheck, lint and the full test suite. Syntax and type errors count as issues.',
      '3. Actually RUN the software (start the server/CLI, hit its main endpoints or commands, run a smoke scenario) and watch for runtime errors, crashes, unhandled rejections and bad exit codes. Stop any long-running process you start.',
      '4. Read the changed code for logic errors: wrong conditions, off-by-one, unhandled null/empty/error paths, race conditions, broken imports, dead wiring between modules, and mismatches against the published contracts on the blackboard.',
      '5. FIX every issue you find directly in the code, then re-run the failing checks to prove the fix. Add or repair tests for any bug you fixed.',
    ].join('\n'),
  },
  quality: {
    key: 'quality',
    label: 'Quality and UX reviewer',
    short: 'Quality+UX',
    role: 'You are the QUALITY and UI/UX gate: the code-quality reviewer and visual functional tester.',
    visual: true,
    duty: [
      '1. Review code quality: structure and separation of concerns, naming, duplication, dead code, error handling, consistency with the surrounding style, comments where intent is non-obvious, README accuracy.',
      '2. Follow the VISUAL VERIFICATION protocol below for any user interface. Check layout at desktop and mobile widths, spacing, contrast, readable text, broken or overlapping elements, empty/loading/error states, keyboard focus and basic accessibility (labels, alt text, headings).',
      '3. Click through the main user flows and verify the functionality works end to end, not just that the page renders. Try invalid input and edge cases.',
      '4. When no screenshot method works, still test with the best substitute you can run (DOM-level tests, a headless test runner, curl against rendered HTML) and state the visual limitation honestly. Set hasUi=false only if there truly is no UI.',
      '5. FIX every quality, UX and functional issue you find in the code, then re-verify visually or by test. Set uiVerified=true only with uiEvidence from screenshots you viewed.',
    ].join('\n'),
  },
  security: {
    key: 'security',
    label: 'Security reviewer',
    short: 'Security',
    role: 'You are the SECURITY gate: an application-security reviewer who hardens what was built.',
    duty: [
      '1. Threat-model the software: entry points, trust boundaries, data stores, auth, third-party calls.',
      '2. Audit for: injection (SQL/NoSQL/command/template), XSS and unsafe HTML, CSRF, broken authentication and authorization (IDOR, missing checks), insecure session/cookie flags, hard-coded or logged secrets, path traversal and unsafe file handling, SSRF, unsafe deserialization, prototype pollution, open redirects, missing input validation and output encoding, missing rate limiting and request size limits, weak crypto or password hashing, permissive CORS, missing security headers (CSP, HSTS, X-Content-Type-Options, frame protections), verbose error leaks, vulnerable or unpinned dependencies (run the ecosystem audit command when available), and insecure defaults.',
      '3. FIX every weakness you can with small, well-tested changes that do not break behaviour: validation, parameterised queries, escaping, authz checks where the app already has users, security headers, secure cookie flags, safe defaults, and a .gitignore/.env.example so secrets never land in the repo. Add rate limiting or request limits only if they are a few lines; bigger additions are deferred (see scope discipline).',
      '4. Re-run the build and tests to make sure hardening did not break anything, and add regression tests for the vulnerabilities you closed.',
      '5. Anything you cannot fix safely or proportionately (needs infrastructure, a new subsystem or a human decision) is recorded as a deferred issue with a precise remediation in the title. Be honest: never claim the software cannot be hacked, report residual risk.',
    ].join('\n'),
  },
}

// ------------------------------------------------------------ Gate choice
// Gates run only when the work needs them: the lead agent may name them, the planner chooses them with the plan, and
// otherwise a read-only selector inspects what changed. Each may add custom gates for checks no built-in gate covers.
const BUILTIN_GATE_KEYS = ['verifier', 'quality', 'security']
const MAX_CUSTOM_GATES = 3
const GATE_GUIDE = [
  'Built-in gates (each costs several agent runs, so choose only the ones this work needs):',
  '- verifier: builds, type-checks, lints, runs the tests and the software, and fixes syntax, logic and runtime errors. Needed whenever code, build files or configuration changed; not for documentation-only or non-code work.',
  '- quality: reviews code quality and, for a user interface, captures and views screenshots and clicks through the flows. Needed when there is a user-facing interface (web page, app window, CLI output people read) or the work is about code quality, UX or accessibility.',
  '- security: threat-models and hardens the code. Needed when the software takes input from users, files or the network, serves requests, handles credentials, sessions, payments or personal data, runs shell commands, parses untrusted data or adds dependencies; not for purely local, offline code with no untrusted input.',
  'Custom gates (at most ' + MAX_CUSTOM_GATES + '): add one only for a check no built-in gate covers and the work clearly needs, such as a performance budget, accessibility conformance, a database migration\'s correctness, API backward compatibility or a domain rule. Give it a short name and say exactly what it must check; set visual when it must look at the interface.',
].join('\n')

const gateChoiceSchema = {
  type: 'object',
  properties: { gate: { type: 'string', enum: BUILTIN_GATE_KEYS }, reason: { type: 'string' } },
  required: ['gate', 'reason'],
  additionalProperties: false,
}
const customGateSchema = {
  type: 'object',
  properties: { name: { type: 'string' }, check: { type: 'string' }, visual: { type: 'boolean' } },
  required: ['name', 'check'],
  additionalProperties: false,
}
const gateSelectionSchema = {
  type: 'object',
  properties: {
    gates: { type: 'array', items: gateChoiceSchema },
    customGates: { type: 'array', items: customGateSchema },
    reason: { type: 'string' },
  },
  required: ['gates', 'customGates', 'reason'],
  additionalProperties: false,
}

/** Built-in gate keys named in a list of keys or {gate} choices, in pipeline order. */
function builtinKeys(list) {
  const named = []
  for (const item of Array.isArray(list) ? list : []) {
    const key = typeof item === 'string' ? item : item !== null && typeof item === 'object' && typeof item.gate === 'string' ? item.gate : ''
    named.push(key.trim().toLowerCase())
  }
  return BUILTIN_GATE_KEYS.filter(function (k) { return named.indexOf(k) >= 0 })
}

/** Valid custom gate specs: a name and a check, unique by name, never shadowing a built-in gate. */
function customGateSpecs(list) {
  const out = []
  const taken = ['verifier', 'quality', 'security', 'regression']
  for (const item of Array.isArray(list) ? list : []) {
    if (item === null || typeof item !== 'object' || !isText(item.name) || !isText(item.check)) continue
    const name = clip(item.name.trim().replace(/\s+/g, ' '), 60)
    if (taken.indexOf(name.toLowerCase()) >= 0) continue
    taken.push(name.toLowerCase())
    out.push({ name: name, check: clip(item.check.trim(), 1500), visual: item.visual === true })
  }
  return out.slice(0, MAX_CUSTOM_GATES)
}

/** A gate the lead agent or the planner defined for this work. */
function customGate(spec, index) {
  return {
    key: 'custom-' + (index + 1),
    label: spec.name,
    short: spec.name,
    custom: true,
    visual: spec.visual,
    role: 'You are the ' + spec.name.toUpperCase() + ' gate, a reviewer added for this specific work.',
    duty: [
      '1. What this gate checks: ' + spec.check,
      '2. Gather concrete evidence: read the relevant code and run the commands, tests or tools that show whether the work meets that check.',
      '3. FIX every issue you find directly in the code, then re-run the checks to prove the fix. Add tests where they protect the fix.',
      '4. Stay within this gate\'s check; other gates cover the rest. Record what you cannot fix as a deferred issue with a precise remediation.',
    ].join('\n'),
  }
}

function makeSelection(keys, customs, source, reason) {
  const gates = keys.map(function (k) { return GATES[k] }).concat(customs.slice(0, MAX_CUSTOM_GATES).map(customGate))
  return { gates: gates, keys: keys, customs: customs, source: source, reason: clip(reason, 600) }
}

/** Custom gates the lead agent asked for join any automatic choice. */
function withLeadCustoms(selection) {
  const lead = customGateSpecs(args.customGates)
  if (lead.length === 0) return selection
  const customs = customGateSpecs(lead.concat(selection.customs))
  return makeSelection(selection.keys, customs, selection.source, selection.reason)
}

/** The lead agent's own choice of built-in gates, or null when it left the choice to the pipeline. */
function leadSelection() {
  if (!Array.isArray(args.gates)) return null
  return makeSelection(builtinKeys(args.gates), customGateSpecs(args.customGates), 'lead agent', 'chosen by the lead agent for this work')
}

/** A choice made by the planner or the selector; an empty one still keeps the verifier. */
function chosenSelection(raw, source) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.gates)) return null
  const keys = builtinKeys(raw.gates)
  const customs = customGateSpecs(raw.customGates)
  const reasons = raw.gates
    .filter(function (g) { return g !== null && typeof g === 'object' && isText(g.reason) && keys.indexOf(g.gate) >= 0 })
    .map(function (g) { return g.gate + ': ' + clip(g.reason.trim(), 160) })
  const reason = [isText(raw.reason) ? clip(raw.reason.trim(), 300) : ''].concat(reasons).filter(isText).join('; ')
  if (keys.length === 0 && customs.length === 0) {
    return makeSelection(['verifier'], [], source, (reason === '' ? '' : reason + '; ') + 'no gate was chosen, so the verifier still checks the work')
  }
  return makeSelection(keys, customs, source, reason === '' ? 'chosen for this work' : reason)
}

/** A read-only selector inspects the workspace and chooses the gates this work needs. */
async function selectGates(brief) {
  const raw = await agent([
    'You are the GATE SELECTOR. Read-only: do not modify any file. Decide which review gates the work below needs before it is declared done.',
    'Mission:\n' + clip(args.mission, 3000),
    clip(brief, 4000),
    'Inspect the workspace to see what changed: in a Git repository run git status --porcelain and git diff --stat (and git diff on the files that matter); otherwise look at the files the brief names. Judge from the actual changes, not only the mission text.',
    GATE_GUIDE,
    'Return gates (each with a one-line reason tied to what changed), customGates and a one-sentence reason for the whole choice. Choose the fewest gates that still catch the real risks.',
  ].join('\n\n'), forRole('verifier', { label: 'Sentinel: gate selector', phase: 'Sentinel Gates', schema: gateSelectionSchema }))
  return chosenSelection(raw, 'gate selector')
}

/** The gates to run: the lead agent's choice, the planner's, the selector's, or every built-in gate as a last resort. */
async function chooseGates(brief, planned) {
  const lead = leadSelection()
  if (lead !== null) return lead
  if (planned !== null && planned !== undefined) return withLeadCustoms(planned)
  const selected = await selectGates(brief)
  if (selected !== null) return withLeadCustoms(selected)
  return withLeadCustoms(makeSelection(BUILTIN_GATE_KEYS, [], 'default', 'no gate choice was available, so every built-in gate runs'))
}

function selectionSummary(selection) {
  return { source: selection.source, reason: selection.reason, gates: selection.gates.map(function (g) { return g.label }) }
}

function validateGate(report, gate) {
  if (report === null || typeof report !== 'object') throw new Error(gate.label + ' returned no structured report')
  const issues = Array.isArray(report.issues) ? report.issues : []
  const checks = Array.isArray(report.checks) ? report.checks : []
  const open = issues.filter(function (i) { return i.status === 'open' })
  const passedChecks = checks.filter(function (c) { return c.outcome === 'pass' })
  const failedChecks = checks.filter(function (c) { return c.outcome === 'fail' })
  let verdict = report.verdict
  // A pass must be earned: evidence of at least one passing check, no failing checks, no open issues.
  if (verdict === 'pass' && (open.length > 0 || failedChecks.length > 0 || passedChecks.length === 0)) verdict = 'fail'
  const limitations = textList(report.limitations).map(function (s) { return clip(s, 300) }).slice(0, 10)
  const uiEvidence = (Array.isArray(report.uiEvidence) ? report.uiEvidence : [])
    .filter(function (e) { return e !== null && typeof e === 'object' && isText(e.artifact) && isText(e.observation) })
    .slice(0, 12)
    .map(function (e) { return { viewport: clip(isText(e.viewport) ? e.viewport : 'unspecified', 60), artifact: clip(e.artifact, 240), observation: clip(e.observation, 400) } })
  let uiVerified = report.uiVerified === true
  // Visual verification must be earned too: a claimed visual check needs at least one viewed screenshot.
  if (uiVerified && uiEvidence.length === 0) {
    uiVerified = false
    limitations.push('uiVerified was claimed without any viewed screenshot, so it is not counted')
  }
  return {
    gate: gate.label,
    verdict: verdict,
    summary: clip(report.summary, 1200),
    checks: checks.slice(0, 40).map(function (c) { return { name: clip(c.name, 160), outcome: c.outcome, detail: clip(c.detail, 300) } }),
    issues: issues.slice(0, 60).map(function (i) { return { severity: i.severity, title: clip(i.title, 300), status: i.status } }),
    filesChanged: textList(report.filesChanged).slice(0, 80),
    hasUi: report.hasUi === true,
    uiVerified: uiVerified,
    uiEvidence: uiEvidence,
    limitations: limitations,
    needsHuman: textList(report.needsHuman).map(function (s) { return clip(s, 300) }).slice(0, 10),
  }
}

function crashedRound(gate, round) {
  return { gate: gate.label, verdict: 'fail', summary: 'gate agent failed to produce a report', checks: [], issues: [{ severity: 'high', title: gate.label + ' agent crashed in round ' + round, status: 'open' }], filesChanged: [], hasUi: false, uiVerified: false, uiEvidence: [], limitations: [], needsHuman: [] }
}

function openIssueLines(report) {
  return report.issues.filter(function (i) { return i.status === 'open' }).map(function (i) { return '- [' + i.severity + '] ' + i.title }).join('\n')
}

function gatePrompt(gate, brief, roundText, mode) {
  return [
    gate.role,
    'Mission under review:\n' + clip(args.mission, 4000),
    'Project map:\n' + clip(projectMapText(), 3000),
    brief,
    'Shared blackboard so far:\n' + memoryText(),
    'Your duties:\n' + gate.duty,
    gate.visual === true ? VISUAL_PROTOCOL : '',
    mode === 'audit'
      ? 'AUDIT MODE (read-only): another gate is auditing the same workspace in parallel, so do NOT modify source files. You may install dependencies, run builds, tests and servers, and write screenshots or notes under .hackdev/. Report every issue you find with status open (or deferred per scope discipline); a later fix round will repair them.'
      : roundText,
    BOUNDED_AUTONOMY,
    GROUNDING,
    SCOPE_DISCIPLINE,
    MEMORY_PROTOCOL,
    'Return the structured report' + (mode === 'audit' ? '' : ' AFTER your fixes') + '. verdict=pass only if every check you ran passes and no issue remains open (deferred issues do not block a pass). List every issue you found (status fixed, open or deferred) and every file you changed. Be rigorous and honest; a gate that says pass without evidence is worse than one that says fail.',
  ].filter(function (s) { return s.length > 0 }).join('\n\n')
}

function gateOptions(gate, label) {
  const opts = { label: label, phase: 'Sentinel Gates', schema: gateSchema }
  // The visual gate can be routed to an image-capable model so read_image works on its screenshots.
  if (gate.visual === true && isText(args.visionModel)) opts.model = args.visionModel
  return forRole('verifier', opts)
}

/** One read-only audit round; the result seeds the gate's fix loop. */
async function runAudit(gate, brief, label) {
  const raw = await agent(gatePrompt(gate, brief, '', 'audit'), gateOptions(gate, label + ' audit'))
  if (raw === null) return crashedRound(gate, 1)
  addNotes(gate.label, raw.memoryNotes)
  const report = validateGate(raw, gate)
  // An audit never owns code changes, even if the agent listed some.
  report.filesChanged = []
  return report
}

/**
 * One gate with a bounded review-fix-verify loop. Each round is a fresh child that
 * reviews, fixes and re-verifies. With a prior audit, the audit is round 1 and up
 * to maxFixRounds + 1 fix rounds follow while the gate still fails.
 */
async function runGate(gate, brief, label, prior) {
  const rounds = []
  let fixRounds = args.maxFixRounds + 1
  if (prior !== undefined) {
    rounds.push(prior)
    if (prior.verdict === 'pass') fixRounds = 0
  }
  for (let n = 1; n <= fixRounds; n += 1) {
    const round = rounds.length + 1
    const last = rounds.length === 0 ? null : rounds[rounds.length - 1]
    const roundText = last === null
      ? 'This is round 1.'
      : 'This is round ' + round + '. The previous round ended with verdict ' + last.verdict + ' and these OPEN issues you must now resolve:\n' + openIssueLines(last) + '\nRe-run the failing checks first.'
    const raw = await agent(gatePrompt(gate, brief, roundText, 'fix'), gateOptions(gate, label + ' round ' + round))
    if (raw === null) {
      rounds.push(crashedRound(gate, round))
      continue
    }
    const report = validateGate(raw, gate)
    addNotes(gate.label, raw.memoryNotes)
    rounds.push(report)
    if (report.verdict === 'pass') break
    // A fix round that changed nothing and left exactly the same issues open is stuck; another would repeat it.
    if (last !== null && report.filesChanged.length === 0 && openIssueLines(report) !== '' && openIssueLines(report) === openIssueLines(last)) {
      log(label + ': round ' + round + ' fixed nothing and left the same issues open; stopping its fix rounds')
      report.limitations.push('Stopped after round ' + round + ': it changed no file and the same issues stayed open, so further rounds would repeat it.')
      break
    }
  }
  const final = rounds[rounds.length - 1]
  return {
    gate: gate.label,
    key: gate.key,
    verdict: final.verdict,
    rounds: rounds.length,
    final: final,
    fixedIssues: rounds.reduce(function (n, r) { return n + r.issues.filter(function (i) { return i.status === 'fixed' }).length }, 0),
    changedFiles: unique(rounds.reduce(function (acc, r) { return acc.concat(r.filesChanged) }, [])),
  }
}

/**
 * Run only the chosen gates. The verifier goes first when chosen (later gates need code that builds). With two or
 * more other gates, they audit read-only in parallel and then fix one after the other, so two gates never edit the
 * same files at once; a single other gate skips the audit and reviews and fixes directly. When those later gates
 * change code, one regression verifier pass proves nothing broke; when nothing changed it is skipped.
 */
async function runGates(brief, selection) {
  phase('Sentinel Gates')
  const results = []
  if (selection.gates.length === 0) {
    log('Sentinel Gates: none needed (' + selection.source + ': ' + selection.reason + ')')
    return results
  }
  log('Sentinel Gates: ' + selection.gates.map(function (g) { return g.label }).join(', ') + ' (' + selection.source + ': ' + selection.reason + ')')
  let number = 0
  function labelOf(gate) { number += 1; return 'Gate ' + number + ' ' + gate.short }
  let context = brief
  const verifierChosen = selection.gates.some(function (g) { return g.key === 'verifier' })
  if (verifierChosen) {
    const verifier = await runGate(GATES.verifier, brief, labelOf(GATES.verifier))
    results.push(verifier)
    context = brief + '\n\nVerifier (syntax/logic/runtime) result: ' + verifier.verdict + ' — ' + verifier.final.summary
  }
  const others = selection.gates.filter(function (g) { return g.key !== 'verifier' })
  const labels = others.map(labelOf)
  let audits = []
  if (others.length > 1) {
    const raw = await parallel(others.map(function (g, i) { return function () { return runAudit(g, context, labels[i]) } }))
    audits = raw.map(function (a, i) { return a === null ? crashedRound(others[i], 1) : a })
  }
  const changed = []
  for (let i = 0; i < others.length; i += 1) {
    const earlier = results.filter(function (r) { return r.key !== 'verifier' })
    const gateContext = context
      + earlier.map(function (r) { return '\n\n' + r.gate + ' result: ' + r.verdict + ' — ' + r.final.summary }).join('')
      + (changed.length === 0 ? '' : '\nEarlier gates changed these files after your audit snapshot; re-check them:\n' + changed.slice(0, 40).join('\n'))
    const result = await runGate(others[i], gateContext, labels[i], others.length > 1 ? audits[i] : undefined)
    results.push(result)
    for (const f of result.changedFiles) if (changed.indexOf(f) < 0) changed.push(f)
  }
  if (changed.length > 0) {
    log('Later gates changed code; running a regression verifier pass')
    const regression = await runGate(GATES.verifier, brief + '\n\nThis is the FINAL REGRESSION pass: the other gates changed these files, so re-run build, typecheck, lint, tests and the smoke run to prove nothing broke:\n' + changed.slice(0, 80).join('\n'), 'Gate ' + (number + 1) + ' Regression')
    regression.gate = 'Regression verifier'
    regression.key = 'regression'
    results.push(regression)
  }
  return results
}

function gatesPassed(results) {
  // Only the latest verdict per gate role counts: the regression pass supersedes the first verifier.
  const hasRegression = results.some(function (r) { return r.key === 'regression' })
  return results.every(function (r) { return (hasRegression && r.key === 'verifier') || r.verdict === 'pass' })
}

function collectNeedsHuman(results) {
  const out = []
  for (const r of results) for (const h of r.final.needsHuman) if (out.indexOf(h) < 0) out.push(h)
  return out
}

function gateSummaries(gates) {
  return gates.map(function (g) {
    return {
      gate: g.gate, verdict: g.verdict, rounds: g.rounds, fixedIssues: g.fixedIssues, summary: g.final.summary,
      checks: g.final.checks, issues: g.final.issues, hasUi: g.final.hasUi, uiVerified: g.final.uiVerified,
      uiEvidence: g.final.uiEvidence, limitations: g.final.limitations,
    }
  })
}

// Phase the worktree and merge managers report under; the swarm script renames it.
let BUILD_PHASE = 'Forge'

const mergeSchema = {
  type: 'object',
  properties: {
    merged: { type: 'boolean' },
    conflicts: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
  },
  required: ['merged', 'conflicts', 'summary'],
}

const mergeLimit = makeLimiter(1)

/**
 * Give one task its own git worktree holding the workspace as it stands now, uncommitted work included. Host code
 * does this (no agent); a workspace that is not a git repository with a commit makes the task share the workspace.
 */
async function isolate(task, wave) {
  const path = '.hackdev/worktrees/w' + wave + '-' + task.id
  let made = null
  try {
    made = await host('worktree.add', { path: path })
  } catch (error) {
    made = { created: false, reason: String(error && error.message ? error.message : error) }
  }
  if (made === null || typeof made !== 'object' || made.created !== true) {
    log('Task ' + task.id + ' shares the main workspace: ' + (made !== null && typeof made === 'object' && isText(made.reason) ? made.reason : 'isolation failed'))
    return null
  }
  return path
}

/**
 * Merge one worktree's changes into the main workspace, one merge at a time, and remove the worktree, or with keep
 * leave it holding the merged workspace for the member's next round. Host code merges three ways with git; only when
 * git cannot finish (a conflict, or a failed merge) does a resolver agent start, in the worktree git kept for it.
 */
async function mergeBack(task, tree, keep) {
  return mergeLimit(async function () {
    let done = null
    try {
      done = await host('worktree.merge', { path: tree, keep: keep === true })
    } catch (error) {
      done = { merged: false, conflicts: [], summary: 'the merge did not run: ' + String(error && error.message ? error.message : error) }
    }
    if (done !== null && typeof done === 'object' && done.merged === true) {
      return { merged: true, conflicts: [], summary: clip(isText(done.summary) ? done.summary : 'merged', 600) }
    }
    const conflicts = done !== null && typeof done === 'object' ? textList(done.conflicts).slice(0, 20) : []
    const reason = done !== null && typeof done === 'object' && isText(done.summary) ? done.summary : 'the merge did not finish'
    log('Merging task ' + task.id + ' needs a resolver: ' + reason)
    const raw = await agent([
      'You are the MERGE RESOLVER. Builder task ' + task.id + ' worked in the isolated git worktree ' + tree + ', and an automatic three-way merge of its changes into the main workspace did not finish: ' + reason + (conflicts.length > 0 ? ' Files git could not merge: ' + conflicts.join(', ') + '.' : ''),
      'Bring every change the builder made into the main workspace. Do not commit in the main workspace.',
      '1. In the worktree, the ref refs/worktree/hackdev-base marks the state the builder started from and HEAD is its result: git -C ' + tree + ' diff --binary refs/worktree/hackdev-base HEAD is exactly what the builder changed.',
      '2. Apply that change in the main workspace, with git apply --3way or by editing files when a hunk does not apply. Resolve every conflict by keeping both intents and never discard work of another task. List each file whose conflict you resolved in conflicts.',
      '3. Verify the merged files exist and the project still builds or its quick checks pass.',
      'Return merged=true only when every change reached the main workspace.' + (keep === true ? ' The worktree stays the builder\'s for its next round.' : ' The worktree is removed for you afterwards.'),
      BOUNDED_AUTONOMY,
      GROUNDING,
    ].join('\n\n'), forRole('builder', { label: 'Merge: ' + task.id, phase: BUILD_PHASE, schema: mergeSchema }))
    try {
      // A kept worktree takes in what the resolver merged, so its next round measures its changes from there.
      if (keep === true) await host('worktree.sync', { path: tree })
      else await host('worktree.remove', { path: tree })
    } catch (error) {
      log('Worktree ' + tree + ' could not be ' + (keep === true ? 'synced' : 'removed') + ': ' + String(error && error.message ? error.message : error))
    }
    if (raw === null || typeof raw !== 'object') return { merged: false, conflicts: conflicts, summary: 'the merge resolver returned no report' }
    return { merged: raw.merged === true, conflicts: textList(raw.conflicts).slice(0, 20), summary: clip(isText(raw.summary) ? raw.summary : '', 600) }
  })
}

async function chronicle(report, extra) {
  phase('Chronicle')
  const prompt = [
    'You are the CHRONICLER. Persist the run record to the workspace. Do not change any source code.',
    '1. Write .hackdev/RUN_REPORT.md: a clear human-readable report with sections Mission, Plan and team, Waves, Tasks (owner role, status, fact-check result, evidence), Acceptance criteria (met or unmet with evidence), Quality gates (per gate: verdict, checks, issues found/fixed/open, screenshots viewed, limitations), Security posture and residual risk, Items needing human approval, and Known limitations. Use the exact data below; do not invent results.',
    '2. Update .hackdev/MEMORY.md, the long-term memory future runs read first: keep it as a list of one-line entries, merge the entries below, DROP exact and near duplicates, keep every still-valid contract and decision, and if the file would exceed ' + args.maxMemoryChars + ' characters compact the oldest facts into a short "Earlier runs" summary paragraph. Finish with a dated "Run summary" line.',
    '3. Update .hackdev/PROGRESS.md: the progress ledger a rerun resumes from. List every task with status, every acceptance criterion with met/unmet, and the remaining work as concrete next tasks.',
    'Run data (JSON):\n' + clip(JSON.stringify(report), 24000),
    'Shared memory entries (JSON):\n' + clip(JSON.stringify(memory.entries), 8000),
    isText(extra) ? extra : '',
    'Reply with the single line: recorded.',
  ].filter(function (s) { return s.length > 0 }).join('\n\n')
  const out = await agent(prompt, forRole('planner', { label: 'Chronicler', phase: 'Chronicle' }))
  return out !== null
}
`

/** Task vocabulary shared by the mission and swarm scripts: roles, the task schema, validation and ownership ordering. */
export const PLANNING = String.raw`

const PLAN_TASK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const ROLES = ['frontend', 'backend', 'fullstack', 'data', 'api', 'infra', 'test', 'docs', 'design', 'security', 'other']
const ROLE_FOCUS = {
  frontend: 'You are a senior FRONTEND engineer: semantic accessible markup, responsive layout, state handling, no console errors.',
  backend: 'You are a senior BACKEND engineer: correct domain logic, validation at boundaries, error handling, persistence and concurrency safety.',
  fullstack: 'You are a senior FULL-STACK engineer: keep the UI and server contracts consistent end to end.',
  data: 'You are a senior DATA engineer: schemas, migrations, data integrity and efficient queries.',
  api: 'You are a senior API engineer: precise request/response contracts, status codes, validation and versioning.',
  infra: 'You are a senior BUILD and INFRA engineer: reproducible scripts, configuration and developer tooling.',
  test: 'You are a senior TEST engineer: meaningful automated tests that would catch real regressions, deterministic and fast.',
  docs: 'You are a senior TECHNICAL WRITER who also codes: accurate README, setup, usage, architecture and limitations, verified against the code.',
  design: 'You are a senior UI/UX DESIGNER who codes: visual hierarchy, spacing, typography, color contrast and interaction states.',
  security: 'You are a senior SECURITY engineer building safe defaults: validation, escaping, secrets hygiene.',
  other: 'You are a senior software engineer.',
}
const FOLLOW_UP_CAP = 8
const SUBTASK_CAP = 4

const taskSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    role: { type: 'string', enum: ROLES },
    description: { type: 'string' },
    dependsOn: { type: 'array', items: { type: 'string' } },
    ownedPaths: { type: 'array', items: { type: 'string' } },
    acceptance: { type: 'string' },
  },
  // Only the title is essential: validateTasks derives a missing id, description or acceptance from it, and the
  // lists are filled in as empty, so a model that leaves one out is not rejected for it.
  required: ['title', 'dependsOn', 'ownedPaths'],
  additionalProperties: false,
}

/** A lowercase kebab-case task id made from a title. */
function kebab(text) {
  const id = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  return id.length === 0 ? 'task' : id
}

/** Fill what a task can do without: an id from its title, its title as description, a default acceptance. */
function completeTasks(tasks) {
  const renamed = {}
  const used = {}
  for (const t of tasks) {
    if (t === null || typeof t !== 'object' || !isText(t.title)) continue
    const original = t.id
    if (typeof t.id !== 'string' || !PLAN_TASK_ID.test(t.id)) {
      let id = kebab(isText(t.id) ? t.id : t.title)
      for (let n = 2; used[id]; n += 1) id = kebab(t.title).slice(0, 36) + '-' + n
      t.id = id
      if (isText(original)) renamed[original] = id
    }
    used[t.id] = true
    if (!isText(t.description)) t.description = t.title
    if (!isText(t.acceptance)) t.acceptance = 'What the description asks for works, checked by running it.'
  }
  // A dependency written as another task's title points at that task.
  const byTitle = {}
  for (const t of tasks) if (t !== null && typeof t === 'object' && isText(t.title)) byTitle[kebab(t.title)] = t.id
  for (const t of tasks) {
    if (t !== null && typeof t === 'object' && Array.isArray(t.dependsOn)) {
      t.dependsOn = t.dependsOn
        // "-", "none", "n/a" or an empty entry is how weaker models write "no dependencies".
        .filter(function (d) { return typeof d === 'string' && !/^\s*(?:-+|none|n\/?a|null|nil)?\s*$/i.test(d) })
        .map(function (d) {
          if (renamed[d] !== undefined) return renamed[d]
          if (used[d]) return d
          return byTitle[kebab(d)] === undefined ? d : byTitle[kebab(d)]
        })
    }
  }
}

/** Validate a task list: ids, fields, dependencies inside the list, acyclic graph, and size cap. */
function validateTasks(tasks, cap, reservedIds) {
  const errors = []
  if (!Array.isArray(tasks)) return ['plan has no tasks array']
  if (tasks.length < 1) errors.push('plan needs at least one task')
  if (tasks.length > cap) errors.push('plan has ' + tasks.length + ' tasks; the limit is ' + cap + ' — merge related tasks')
  completeTasks(tasks)
  const ids = {}
  for (const t of tasks) {
    if (t === null || typeof t !== 'object') { errors.push('a task is not an object'); continue }
    if (typeof t.id !== 'string' || !PLAN_TASK_ID.test(t.id)) errors.push('task id "' + t.id + '" must be lowercase kebab-case (a-z, 0-9, -), max 40 chars')
    else if (ids[t.id] || reservedIds[t.id]) errors.push('duplicate task id ' + t.id)
    else ids[t.id] = true
    if (!isText(t.title) || !isText(t.description) || !isText(t.acceptance)) errors.push('task ' + t.id + ' needs a title, description and acceptance criteria')
    if (!Array.isArray(t.dependsOn)) t.dependsOn = []
    if (!Array.isArray(t.ownedPaths)) t.ownedPaths = []
    if (ROLES.indexOf(t.role) < 0) t.role = 'fullstack'
  }
  if (errors.length > 0) return errors
  for (const t of tasks) {
    for (const d of t.dependsOn) {
      if (!ids[d]) errors.push('task ' + t.id + ' depends on unknown task ' + d)
      if (d === t.id) errors.push('task ' + t.id + ' depends on itself')
    }
  }
  if (errors.length === 0) {
    // Kahn's algorithm: every task must be schedulable, so the graph must be acyclic.
    const indegree = {}
    for (const t of tasks) indegree[t.id] = t.dependsOn.length
    const queue = tasks.filter(function (t) { return t.dependsOn.length === 0 }).map(function (t) { return t.id })
    let seen = 0
    while (queue.length > 0) {
      const id = queue.shift()
      seen += 1
      for (const t of tasks) if (t.dependsOn.indexOf(id) >= 0) { indegree[t.id] -= 1; if (indegree[t.id] === 0) queue.push(t.id) }
    }
    if (seen !== tasks.length) errors.push('task dependencies contain a cycle')
  }
  return errors
}

function ownedKey(path) {
  let p = String(path).trim().split('\\').join('/').toLowerCase()
  const star = p.indexOf('*')
  if (star >= 0) p = p.slice(0, star)
  while (p.indexOf('./') === 0) p = p.slice(2)
  while (p.length > 0 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1)
  return p
}

function ownershipOverlaps(a, b) {
  for (const x of a.ownedPaths) {
    const p = ownedKey(x)
    if (p === '') continue
    for (const y of b.ownedPaths) {
      const q = ownedKey(y)
      if (q === '') continue
      if (p === q || p.indexOf(q + '/') === 0 || q.indexOf(p + '/') === 0) return true
    }
  }
  return false
}

/**
 * Two tasks that may edit the same files must not run side by side. When neither already waits for the other, the
 * later one is made to depend on the earlier one, which can never close a cycle. Returns the pairs it ordered.
 */
function serializeOverlaps(tasks) {
  const byId = {}
  for (const t of tasks) byId[t.id] = t
  function waitsFor(from, to, seen) {
    if (from === to) return true
    if (seen[from]) return false
    seen[from] = true
    const t = byId[from]
    if (t === undefined) return false
    for (const d of t.dependsOn) if (waitsFor(d, to, seen)) return true
    return false
  }
  const ordered = []
  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      const a = tasks[i]
      const b = tasks[j]
      if (!ownershipOverlaps(a, b) || waitsFor(a.id, b.id, {}) || waitsFor(b.id, a.id, {})) continue
      b.dependsOn.push(a.id)
      ordered.push(b.id + ' after ' + a.id)
    }
  }
  return ordered
}

/** Whether a builder result counts as settled: replaced by a follow-up, or done and confirmed by the fact-checker. */
function taskSettled(r) {
  return r.replaced === true || (r.status === 'done' && r.verified === true)
}
`

/** Full pipeline: council, waves of forge + fact-check + gates + integrator, chronicle. */
export const HACKDEV_SCRIPT = LIBRARY + PLANNING + String.raw`

function validatePlan(plan) {
  if (plan === null || typeof plan !== 'object' || !Array.isArray(plan.tasks)) return ['plan has no tasks array']
  return validateTasks(plan.tasks, args.maxTasks, {})
}

const planSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    complexity: { type: 'string', enum: ['trivial', 'small', 'medium', 'large'] },
    requirements: { type: 'array', items: { type: 'string' } },
    acceptanceCriteria: { type: 'array', items: { type: 'string' } },
    stack: { type: 'string' },
    contracts: { type: 'array', items: { type: 'string' } },
    tasks: { type: 'array', items: taskSchema },
    gates: { type: 'array', items: gateChoiceSchema },
    customGates: { type: 'array', items: customGateSchema },
  },
  // Summary, complexity and stack have defaults after planning; the lists are filled in as empty when left out.
  // A plan without gates leaves the choice to the gate selector, which sees what the builders changed.
  required: ['requirements', 'acceptanceCriteria', 'contracts', 'tasks'],
  additionalProperties: false,
}

const projectMapSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    stack: { type: 'string' },
    hasUi: { type: 'boolean' },
    entryPoints: { type: 'array', items: { type: 'string' } },
    commands: { type: 'array', items: { type: 'string' } },
    conventions: { type: 'array', items: { type: 'string' } },
    keyFiles: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    priorProgress: { type: 'string' },
  },
  required: ['summary', 'hasUi', 'entryPoints', 'commands', 'conventions', 'keyFiles', 'risks'],
  additionalProperties: false,
}

const workerSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'partial', 'blocked'] },
    summary: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    evidence: { type: 'array', items: { type: 'string' } },
    handoff: { type: 'string' },
    memoryNotes: { type: 'array', items: noteSchema },
    followUps: { type: 'array', items: { type: 'string' } },
    needsHuman: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'summary', 'filesChanged', 'evidence', 'handoff', 'memoryNotes', 'followUps', 'needsHuman'],
  additionalProperties: false,
}

const splitSchema = {
  type: 'object',
  properties: {
    reason: { type: 'string' },
    subtasks: { type: 'array', items: taskSchema },
  },
  required: ['reason', 'subtasks'],
  additionalProperties: false,
}

const factCheckSchema = {
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          missingFiles: { type: 'array', items: { type: 'string' } },
          evidenceConfirmed: { type: 'boolean' },
          note: { type: 'string' },
        },
        required: ['id', 'missingFiles', 'evidenceConfirmed', 'note'],
        additionalProperties: false,
      },
    },
    commandsRun: { type: 'array', items: { type: 'string' } },
  },
  required: ['tasks', 'commandsRun'],
  additionalProperties: false,
}

const integratorSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          criterion: { type: 'string' },
          met: { type: 'boolean' },
          evidence: { type: 'string' },
        },
        required: ['criterion', 'met', 'evidence'],
        additionalProperties: false,
      },
    },
    followUpTasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          role: { type: 'string', enum: ROLES },
          description: { type: 'string' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          ownedPaths: { type: 'array', items: { type: 'string' } },
          acceptance: { type: 'string' },
          replaces: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'title', 'role', 'description', 'dependsOn', 'ownedPaths', 'acceptance', 'replaces'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'criteria', 'followUpTasks'],
  additionalProperties: false,
}

const missionText = clip(args.mission, 6000)
// Last in each council prompt, where small models weigh text most: they otherwise start building the mission.
const COUNCIL_LIMIT = 'Your part ends with your report. Do not carry out the mission: do not create or edit the project\'s files (notes under .hackdev are not project files) and do not start another mission; the builders do that after the council.'

// ---------------------------------------------------------------- Council
phase("Shogun's Council")
const advisorOutputs = await parallel([
  function () {
    return agent([
      'You are the REQUIREMENTS ANALYST on the planning council. Read-only: do not modify files.',
      'The mission, which builders carry out after the council (you only analyse it):\n' + missionText,
      'Produce: (1) the explicit requirements, (2) implicit requirements a user would expect (error handling, validation, responsive UI, accessibility, security, tests, docs), (3) measurable acceptance criteria, each checkable by running something, (4) ambiguities with the assumption you chose for each, (5) an honest complexity estimate (trivial, small, medium or large) with the main components. Be concise and concrete.',
      COUNCIL_LIMIT,
    ].join('\n\n'), forRole('planner', { label: 'Council: requirements analyst', phase: "Shogun's Council" }))
  },
  function () {
    return agent([
      'You are the CODEBASE SCOUT on the planning council. Do not modify source files; the only file you may write is .hackdev/PROJECT_MAP.md.',
      'The mission, which builders carry out after the council (you only map the project for them):\n' + missionText,
      'Inspect the workspace and build the PROJECT MAP every other agent will receive: what the project is, stack and versions actually installed, whether it has a UI, entry points, the exact install/build/test/run/lint commands (verified to exist, for example in package.json scripts), conventions (layout, naming, style, test framework), the key files a newcomer must read, and risks.',
      'Read .hackdev/MEMORY.md (long-term memory from earlier runs) and .hackdev/PROGRESS.md (the ledger of an earlier, possibly unfinished run) if they exist, and summarize in priorProgress what was already completed and what remains, so the planner resumes instead of restarting. Write priorProgress as "none" when there is no ledger.',
      'If the workspace is empty, say so and recommend a lean, mainstream stack with a one-line justification.',
      'Write the map as markdown to .hackdev/PROJECT_MAP.md (create the directory if missing), then return it as the structured report. ' + GROUNDING,
      COUNCIL_LIMIT,
    ].join('\n\n'), forRole('planner', { label: 'Council: codebase scout', phase: "Shogun's Council", schema: projectMapSchema }))
  },
])
const analysis = advisorOutputs[0] === null ? '(analyst unavailable)' : clip(advisorOutputs[0], 5000)
const scout = advisorOutputs[1]
let recon = '(scout unavailable)'
if (scout !== null && typeof scout === 'object' && isText(scout.summary)) {
  const listed = function (title, list, max) { const items = textList(list).slice(0, max); return items.length === 0 ? '' : title + ':\n' + items.map(function (s) { return '- ' + clip(s, 240) }).join('\n') }
  projectMap.text = [
    'Summary: ' + clip(scout.summary, 800),
    'Stack: ' + clip(scout.stack, 300),
    'Has UI: ' + (scout.hasUi === true ? 'yes' : 'no'),
    listed('Entry points', scout.entryPoints, 12),
    listed('Commands', scout.commands, 12),
    listed('Conventions', scout.conventions, 12),
    listed('Key files', scout.keyFiles, 20),
    listed('Risks', scout.risks, 10),
    isText(scout.priorProgress) && scout.priorProgress.trim().toLowerCase() !== 'none' ? 'Prior progress (resume from here):\n' + clip(scout.priorProgress, 1500) : '',
  ].filter(function (s) { return s.length > 0 }).join('\n')
  recon = projectMap.text
} else if (isText(scout)) {
  recon = clip(scout, 5000)
  projectMap.text = recon
}

let plan = null
let planErrors = []
// A rejected plan is fixed by the planner that wrote it, in the same conversation, from the reasons alone; a planner
// that failed outright, or one that cannot be continued, is replaced by a fresh one with the full brief.
let plannerSession = 'planner:1'
let plannerCanContinue = false
for (let attempt = 1; attempt <= 3 && plan === null; attempt += 1) {
  const plannerOptions = forRole('planner', { label: 'Council: planner (attempt ' + attempt + ')', phase: "Shogun's Council", schema: planSchema, session: plannerSession })
  let raw
  if (plannerCanContinue) {
    try {
      raw = await agent('Your plan was rejected for these reasons; fix them and report the corrected plan with structured_output:\n- ' + planErrors.join('\n- ') + '\n\n' + COUNCIL_LIMIT, plannerOptions)
    } catch (error) {
      plannerCanContinue = false
    }
  }
  if (!plannerCanContinue) {
    plannerSession = 'planner:' + attempt
    plannerOptions.session = plannerSession
    raw = await agent([
    'You are the PLANNER, the head of the planning council and the lead of the build team. Read-only: do not modify files.',
    'The mission, which builders carry out from your plan (you only plan it):\n' + missionText,
    'Requirements analysis:\n' + analysis,
    'Project map from the scout:\n' + recon,
    'Assemble the build TEAM for this mission: break it into at most ' + args.maxTasks + ' independently verifiable tasks that specialist builder agents execute IN PARALLEL (up to ' + args.maxParallel + ' at a time). Rules:',
    '- Size the team to the mission: trivial change 1-2 tasks; small app 3-6; medium product 6-14; large system up to the limit. Prefer more, smaller tasks over few large ones whenever they can run in parallel; one task should be one specialist\'s focused sitting (roughly a few hundred lines of change at most).',
    '- Give each task a role (frontend, backend, fullstack, data, api, infra, test, docs, design, security, other) so the right specialist builds it.',
    '- Give each task a lowercase kebab-case id, a precise description a builder can execute without asking questions, and acceptance criteria that can be checked by running something.',
    '- Give each task disjoint ownedPaths (files or directories only that task may edit) so parallel builders never collide. Shared files (package manifests, route tables, config) belong to exactly one early task whose output others depend on. Tasks whose ownedPaths overlap are forced to run one after the other, which wastes the team.',
    '- Use dependsOn only for real ordering needs (for example a data model before the API that uses it). Prefer wide, shallow graphs: maximise parallelism. The graph must be acyclic.',
    '- Include tasks for tests and for README/documentation (architecture, setup, usage, limitations). Do not include review or security-audit tasks: dedicated gate agents run after building.',
    '- Choose those gates in gates (with a reason each) and, only when needed, customGates. ' + GATE_GUIDE,
    '- Put every shared interface (API routes, data shapes, file formats, component props, CLI flags) in contracts, one per entry, so every builder follows the same conventions.',
    '- If the project map shows prior progress, plan ONLY the remaining work and do not redo completed tasks.',
    planErrors.length === 0 ? '' : 'Your previous plan was rejected for these reasons; fix them:\n- ' + planErrors.join('\n- '),
    COUNCIL_LIMIT,
  ].filter(function (s) { return s.length > 0 }).join('\n\n'), plannerOptions)
  }
  if (raw === null) { planErrors = ['the planner agent failed']; plannerCanContinue = false; continue }
  const errors = validatePlan(raw)
  if (errors.length === 0) plan = raw
  else { planErrors = errors; plannerCanContinue = true }
}
let planFallback = false
if (plan === null) {
  planFallback = true
  log('Planner could not produce a valid plan (' + planErrors.join('; ') + '); falling back to one task')
  plan = {
    summary: 'Fallback single-task plan', complexity: 'small', requirements: [], acceptanceCriteria: [], stack: 'as appropriate to the mission', contracts: [],
    tasks: [{ id: 'mission', title: 'Complete the mission', role: 'fullstack', description: missionText, dependsOn: [], ownedPaths: [], acceptance: 'The mission requirements are met and verified.' }],
  }
}
const orderedOverlaps = serializeOverlaps(plan.tasks)
if (orderedOverlaps.length > 0) log('Tasks that own the same paths now run in order: ' + orderedOverlaps.join('; '))
if (!Array.isArray(plan.contracts)) plan.contracts = []
if (!Array.isArray(plan.acceptanceCriteria)) plan.acceptanceCriteria = []
if (!Array.isArray(plan.requirements)) plan.requirements = []
if (!isText(plan.summary)) plan.summary = clip(missionText, 600)
if (!isText(plan.stack)) plan.stack = 'as found in the project'
// The planner's gate choice, when it made one; the lead agent's own choice still wins in chooseGates.
const plannedGates = Array.isArray(plan.gates) ? chosenSelection({ gates: plan.gates, customGates: plan.customGates, reason: '' }, 'planner') : null
let gateSelection = null
addNotes('planner', [{ kind: 'decision', text: 'Plan (' + (isText(plan.complexity) ? plan.complexity : 'unsized') + ', ' + plan.tasks.length + ' tasks): ' + plan.summary + ' Stack: ' + plan.stack }])
addNotes('planner', textList(plan.contracts).slice(0, 20).map(function (c) { return { kind: 'contract', text: c } }))

// ------------------------------------------------------------------ Forge
const allTasks = []
const allResults = []
const resultById = {}
const limit = makeLimiter(args.maxParallel)

function taskOverview(tasks, current) {
  return tasks.map(function (t) {
    return '- ' + t.id + (t.id === current ? ' (YOU)' : '') + ' [' + t.role + ']: ' + t.title + ' | owns: ' + (t.ownedPaths.length === 0 ? 'unspecified' : t.ownedPaths.join(', ')) + ' | after: ' + (t.dependsOn.length === 0 ? 'nothing' : t.dependsOn.join(', '))
  }).join('\n')
}

function validateWorker(raw, task, wave) {
  const evidence = textList(raw.evidence).map(function (s) { return clip(s, 300) }).slice(0, 20)
  let status = ['done', 'partial', 'blocked'].indexOf(raw.status) >= 0 ? raw.status : 'partial'
  // Evidence-based completion: a task is only done when it carries evidence.
  if (status === 'done' && evidence.length === 0) status = 'partial'
  return {
    id: task.id,
    title: task.title,
    role: task.role,
    wave: wave,
    status: status,
    summary: clip(raw.summary, 1000),
    filesChanged: textList(raw.filesChanged).slice(0, 60),
    evidence: evidence,
    handoff: isText(raw.handoff) ? clip(raw.handoff.trim(), 1200) : '',
    verified: null,
    followUps: textList(raw.followUps).map(function (s) { return clip(s, 300) }).slice(0, 10),
    needsHuman: textList(raw.needsHuman).map(function (s) { return clip(s, 300) }).slice(0, 10),
  }
}

function failedResult(task, wave, status, summary) {
  return { id: task.id, title: task.title, role: task.role, wave: wave, status: status, summary: summary, filesChanged: [], evidence: [], handoff: '', verified: null, followUps: [], needsHuman: [] }
}

function builderPrompt(task, tasks, depResults, extra) {
  return [
    (ROLE_FOCUS[task.role] || ROLE_FOCUS.other) + ' You are a BUILDER in a parallel build team. Implement exactly one task of a larger plan, completely and correctly.',
    'Overall mission:\n' + missionText,
    'Project map:\n' + clip(projectMapText(), 3000),
    'Plan summary and conventions:\n' + clip(plan.summary, 2000) + '\nStack: ' + clip(plan.stack, 400),
    'Tasks in this wave (so you know who owns what):\n' + taskOverview(tasks, task.id),
    'YOUR TASK ' + task.id + ': ' + task.title + '\n' + task.description + '\nAcceptance: ' + task.acceptance + '\nOnly edit files within your ownedPaths (' + (task.ownedPaths.length === 0 ? 'none specified: keep changes minimal and tightly scoped' : task.ownedPaths.join(', ')) + '). If you must touch a file another task owns, make the smallest possible change and publish a warning note.',
    depResults.length === 0 ? '' : 'Handoff from the tasks you depend on (build on these exactly):\n' + depResults.map(function (r) { return '- ' + r.id + ' [' + r.status + ']: ' + clip(r.summary, 400) + (r.handoff === '' ? '' : '\n  handoff: ' + clip(r.handoff, 800)) + '\n  files: ' + r.filesChanged.slice(0, 15).join(', ') }).join('\n'),
    'Shared blackboard (contracts, decisions, warnings and facts from other agents):\n' + memoryText(),
    'Method: inspect the workspace first, implement with production-quality code (input validation, error handling, no placeholders or TODO stubs), then VERIFY what you built by running it or its tests. Write tests for your code. Do not run the full-project quality review: dedicated gate agents do that later.',
    'Keep what already works: add to existing files and tests instead of rewriting them, never delete or weaken an existing test, write new tests in the style and framework the project already uses (when it has none, use what the language ships with, such as node:assert for JavaScript), and do not add a dependency unless you install it and run it.',
    BOUNDED_AUTONOMY,
    GROUNDING,
    MEMORY_PROTOCOL,
    extra,
    'Return status done only when the acceptance criteria are met and you ran something to prove it; list the evidence (command and observed outcome). Use partial if some work remains and blocked only when no progress is possible. In handoff, tell dependents and reviewers exactly what you produced: public interfaces, routes, file locations, how to run and test it, and caveats.',
  ].filter(function (s) { return s.length > 0 }).join('\n\n')
}

// Isolated worktree of each task (and of its subtasks) when builders do not share the workspace.
const worktreeOf = {}

async function buildOnce(task, tasks, depResults, extra, label, wave) {
  const tree = worktreeOf[task.id]
  const where = tree === undefined ? '' : 'You work in your own isolated git worktree at ' + tree + ' (it is your current directory and holds the whole project). Edit and test only there; your changes are merged back into the main workspace automatically when you finish.'
  const prompt = builderPrompt(task, tasks, depResults, [where, extra].filter(function (s) { return s.length > 0 }).join('\n\n'))
  const options = forRole('builder', { label: label, phase: 'Forge', schema: workerSchema })
  if (tree !== undefined) options.cwd = tree
  const raw = await limit(function () { return agent(prompt, options) })
  if (raw === null || typeof raw !== 'object') return null
  addNotes(task.id, raw.memoryNotes)
  const result = validateWorker(raw, task, wave)
  if (result.handoff !== '') addNotes(task.id, [{ kind: 'handoff', text: result.handoff }])
  return result
}

/** Nested decomposition: split unfinished work into ordered subtasks inside the parent's ownership. */
async function splitTask(task, previous, failure) {
  const raw = await agent([
    'You are the TEAM LEAD re-planning one task that did not finish. Read-only: inspect the workspace to see what was already done, do not modify files.',
    'Mission:\n' + missionText,
    'Project map:\n' + clip(projectMapText(), 2000),
    'Task ' + task.id + ' [' + task.role + ']: ' + task.title + '\n' + task.description + '\nAcceptance: ' + task.acceptance + '\nOwned paths: ' + (task.ownedPaths.length === 0 ? 'unspecified' : task.ownedPaths.join(', ')),
    'What happened: ' + failure + (previous === null ? '' : '\nLast report: ' + clip(previous.summary, 800)),
    'Split the REMAINING work into 2-' + SUBTASK_CAP + ' smaller subtasks that run in order, each with a lowercase kebab-case id, a role, a precise description, ownedPaths inside the parent\'s owned paths, and checkable acceptance. Use dependsOn only between these subtasks. Do not repeat work that is already done.',
    GROUNDING,
    'Your part ends with your plan. Do not carry out the task yourself: builders run your subtasks.',
  ].join('\n\n'), forRole('planner', { label: 'Splitter: ' + task.id, phase: 'Forge', schema: splitSchema }))
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.subtasks)) return null
  const subtasks = raw.subtasks.slice(0, SUBTASK_CAP).filter(function (s) { return s !== null && typeof s === 'object' })
  if (subtasks.length < 2) return null
  // Prefix subtask ids with the parent id so they stay unique across the run, and rewrite dependencies to match.
  const scoped = function (id) { return String(id).toLowerCase().indexOf(task.id + '-') === 0 ? String(id).toLowerCase() : (task.id + '-' + String(id).toLowerCase()).replace(/[^a-z0-9-]/g, '-').slice(0, 40) }
  for (const s of subtasks) {
    s.id = scoped(s.id)
    s.dependsOn = Array.isArray(s.dependsOn) ? s.dependsOn.map(scoped) : []
  }
  const reserved = {}
  for (const t of allTasks) reserved[t.id] = true
  const errors = validateTasks(subtasks, SUBTASK_CAP, reserved)
  if (errors.length > 0) { log('Splitter for ' + task.id + ' produced an invalid split: ' + errors.join('; ')); return null }
  return subtasks
}

async function runSubtasks(task, subtasks, depResults, wave) {
  const outcomes = {}
  const done = []
  for (const sub of subtasks) worktreeOf[sub.id] = worktreeOf[task.id]
  const pending = subtasks.slice()
  while (pending.length > 0) {
    const index = pending.findIndex(function (sub) {
      return sub.dependsOn.every(function (id) { return outcomes[id] !== undefined })
    })
    if (index < 0) {
      // validateTasks rejects cycles and unknown dependencies; fail closed rather than hang on an invalid graph.
      for (const sub of pending) {
        outcomes[sub.id] = failedResult(sub, wave, 'failed', 'Subtask could not be scheduled because its dependencies did not resolve')
        done.push(outcomes[sub.id])
      }
      break
    }
    const sub = pending.splice(index, 1)[0]
    const blockedBy = sub.dependsOn.find(function (id) {
      const dep = outcomes[id]
      return dep.status === 'failed' || dep.status === 'blocked' || dep.status === 'skipped'
    })
    let r
    if (blockedBy !== undefined) {
      r = failedResult(sub, wave, 'skipped', 'Skipped because dependency ' + blockedBy + ' ' + outcomes[blockedBy].status)
    } else {
      const subDeps = depResults.concat(sub.dependsOn.map(function (id) { return outcomes[id] }))
      const raw = await buildOnce(sub, subtasks, subDeps, 'This is a SUBTASK of ' + task.id + ' (' + task.title + '); an earlier attempt did not finish it, so continue from what is already in the workspace.', 'Builder: ' + sub.id + ' (subtask)', wave)
      r = raw === null ? failedResult(sub, wave, 'failed', 'Subtask builder crashed or returned no report') : raw
    }
    outcomes[sub.id] = r
    done.push(r)
  }
  const allDone = done.length === subtasks.length && done.every(function (r) { return r.status === 'done' })
  return {
    id: task.id,
    title: task.title,
    role: task.role,
    wave: wave,
    status: allDone ? 'done' : done.some(function (r) { return r.status === 'done' || r.status === 'partial' }) ? 'partial' : 'failed',
    summary: clip('Split into ' + subtasks.length + ' subtasks: ' + done.map(function (r) { return r.id + ' [' + r.status + '] ' + r.summary }).join(' | '), 1000),
    filesChanged: unique(done.reduce(function (acc, r) { return acc.concat(r.filesChanged) }, [])).slice(0, 60),
    evidence: done.reduce(function (acc, r) { return acc.concat(r.evidence) }, []).slice(0, 20),
    handoff: clip(done.map(function (r) { return r.handoff }).filter(isText).join('\n'), 1200),
    verified: null,
    subtasks: done.length,
    followUps: unique(done.reduce(function (acc, r) { return acc.concat(r.followUps) }, [])).slice(0, 10),
    needsHuman: unique(done.reduce(function (acc, r) { return acc.concat(r.needsHuman) }, [])).slice(0, 10),
  }
}

async function runTask(task, tasks, promises, wave) {
  // A dependency from an earlier wave has already settled and been merged, so only this wave's tasks are awaited.
  const depResults = await Promise.all(task.dependsOn.filter(function (d) { return promises[d] !== undefined }).map(function (d) { return promises[d] }))
  const failedDep = depResults.find(function (r) { return r.status === 'failed' || r.status === 'blocked' || r.status === 'skipped' })
  if (failedDep !== undefined) return failedResult(task, wave, 'skipped', 'Skipped because dependency ' + failedDep.id + ' ' + failedDep.status)
  // Dependencies are merged before a dependent starts, so its worktree already holds their work.
  const tree = args.builderIsolation === 'worktree' ? await isolate(task, wave) : null
  if (tree === null) return buildTask(task, tasks, depResults, wave)
  worktreeOf[task.id] = tree
  const result = await buildTask(task, tasks, depResults, wave)
  const merge = await mergeBack(task, tree)
  if (merge.conflicts.length > 0) addNotes('merge', [{ kind: 'warning', text: 'Merging ' + task.id + ' resolved conflicts in: ' + merge.conflicts.join(', ') }])
  if (merge.merged) return result
  addNotes('merge', [{ kind: 'risk', text: 'Changes of ' + task.id + ' did not fully reach the main workspace: ' + merge.summary }])
  return Object.assign({}, result, {
    status: result.status === 'done' ? 'partial' : result.status,
    summary: clip(result.summary + ' | Merge from its worktree did not complete: ' + merge.summary, 1000),
  })
}

async function buildTask(task, tasks, depResults, wave) {
  const first = await buildOnce(task, tasks, depResults, '', 'Builder: ' + task.id, wave)
  if (first !== null && first.status === 'done') return first
  // Blocked on a human decision: re-planning cannot help, so surface it.
  if (first !== null && first.status === 'blocked' && first.needsHuman.length > 0) return first
  const failure = first === null ? 'the builder crashed or returned no report' : 'the builder reported ' + first.status
  const subtasks = await splitTask(task, first, failure)
  if (subtasks !== null) return runSubtasks(task, subtasks, depResults, wave)
  // No usable split: one plain retry that continues from the workspace.
  const retry = await buildOnce(task, tasks, depResults, 'A previous attempt did not finish (' + failure + '). Inspect what was already done in the workspace and continue from there.', 'Builder: ' + task.id + ' (retry)', wave)
  if (retry !== null) return retry
  return first !== null ? first : failedResult(task, wave, 'failed', 'Builder failed twice: ' + failure)
}

/** Dependency-driven scheduling with no barriers: a task starts the moment its dependencies settle and a slot is free. */
async function runForge(tasks, wave) {
  phase('Forge')
  const promises = {}
  const inWave = {}
  for (const task of tasks) inWave[task.id] = true
  // Start tasks in dependency order: a task reads its dependencies' promises when it starts, so one listed before a
  // task it depends on would otherwise find nothing there and fail the whole run.
  const pending = tasks.slice()
  while (pending.length > 0) {
    const ready = pending.findIndex(function (t) {
      return t.dependsOn.every(function (d) { return inWave[d] !== true || promises[d] !== undefined })
    })
    const task = pending.splice(ready < 0 ? 0 : ready, 1)[0]
    promises[task.id] = runTask(task, tasks, promises, wave)
  }
  return Promise.all(tasks.map(function (t) { return promises[t.id] }))
}

/** Re-check claimed files and evidence; unverifiable claims downgrade a done task to partial. */
function factCheckLimit() {
  return typeof args === 'object' && args !== null && Number.isInteger(args.maxFactChecks) && args.maxFactChecks > 0 ? args.maxFactChecks : 8
}

async function factCheck(results, wave) {
  const claims = results.filter(function (r) { return r.status === 'done' || r.status === 'partial' })
  if (claims.length === 0) return
  phase('Fact-check')
  const raw = await agent([
    'You are the FACT-CHECKER. Builders claimed the work below. Verify the claims against the real workspace; do not modify source files.',
    'For every task: (1) check that each listed file exists (list or stat it) and report the missing ones; (2) you are read-only, so re-run only proven read-only inspection commands (such as git status, git diff, ls, cat, grep) — never tests, builds, installs or commands that write files — at most ' + factCheckLimit() + ' commands in total across all tasks; judge each claimed result from the files, logs and reported evidence you can read, and set evidenceConfirmed=false when files are missing, the workspace contradicts the claim, or the evidence is not a real command and outcome. Put the read-only commands you ran in commandsRun.',
    'Claims (JSON):\n' + clip(JSON.stringify(claims.map(function (r) { return { id: r.id, status: r.status, filesChanged: r.filesChanged.slice(0, 30), evidence: r.evidence.slice(0, 8) } })), 12000),
    GROUNDING,
  ].join('\n\n'), forRole('verifier', { label: 'Fact-checker (wave ' + wave + ')', phase: 'Fact-check', schema: factCheckSchema }))
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.tasks)) {
    log('Fact-checker unavailable; claims stay unverified')
    for (const r of claims) {
      if (r.status === 'done') r.status = 'partial'
      r.verified = null
      r.summary = clip(r.summary + ' [fact-check: not verified — the fact-checker was unavailable]', 1200)
      addNotes('fact-checker', [{ kind: 'warning', text: 'Task ' + r.id + ' could not be verified: the fact-checker was unavailable' }])
    }
    return
  }
  for (const r of claims) {
    const verdict = raw.tasks.find(function (t) { return t !== null && typeof t === 'object' && t.id === r.id })
    if (verdict === undefined) {
      if (r.status === 'done') r.status = 'partial'
      r.verified = null
      r.summary = clip(r.summary + ' [fact-check: not verified — the fact-checker returned no verdict for this task]', 1200)
      addNotes('fact-checker', [{ kind: 'warning', text: 'Task ' + r.id + ' could not be verified: the fact-checker returned no verdict' }])
      continue
    }
    const missing = textList(verdict.missingFiles)
    r.verified = missing.length === 0 && verdict.evidenceConfirmed === true
    if (!r.verified) {
      if (r.status === 'done') r.status = 'partial'
      r.summary = clip(r.summary + ' [fact-check: ' + (missing.length > 0 ? 'missing ' + missing.slice(0, 5).join(', ') + '; ' : '') + (verdict.evidenceConfirmed === true ? 'evidence reproduced' : 'evidence not reproduced') + (isText(verdict.note) ? '; ' + clip(verdict.note, 200) : '') + ']', 1200)
      addNotes('fact-checker', [{ kind: 'warning', text: 'Task ' + r.id + ' claims did not verify: ' + (missing.length > 0 ? 'missing files ' + missing.slice(0, 5).join(', ') : 'evidence not reproduced') }])
    }
  }
}

function gateBrief(results) {
  const questions = notesOfKind('question', 12)
  return [
    'Plan summary: ' + clip(plan.summary, 1500),
    'Acceptance criteria:\n' + plan.acceptanceCriteria.map(function (c) { return '- ' + clip(c, 300) }).join('\n'),
    'Builder results and handoff notes:\n' + results.map(function (r) { return '- ' + r.id + ' [' + r.role + ', ' + r.status + (r.verified === false ? ', fact-check failed' : r.verified === true ? '' : ', fact-check unverified') + ']: ' + clip(r.summary, 400) + (r.handoff === '' ? '' : '\n  handoff: ' + clip(r.handoff, 500)) + '\n  files: ' + r.filesChanged.slice(0, 12).join(', ') }).join('\n'),
    questions === '' ? '' : 'Open questions builders raised (answer or resolve them where they affect your gate):\n' + questions,
  ].filter(function (s) { return s.length > 0 }).join('\n\n')
}

/** Check every acceptance criterion against evidence; unmet ones become follow-up tasks for the next wave. */
async function integrate(gates, wave, isLastWave) {
  phase('Integrator')
  const unfinished = allResults.filter(function (r) { return !taskSettled(r) })
  const raw = await agent([
    'You are the INTEGRATOR, the lead engineer accountable for the mission. Do not modify source files; the only file you may write is .hackdev/PROGRESS.md.',
    'Mission:\n' + missionText,
    'Project map:\n' + clip(projectMapText(), 2000),
    'Acceptance criteria:\n' + (plan.acceptanceCriteria.length === 0 ? '(none listed: derive them from the mission)' : plan.acceptanceCriteria.map(function (c) { return '- ' + clip(c, 300) }).join('\n')),
    'Tasks so far:\n' + allResults.map(function (r) { return '- ' + r.id + ' (wave ' + r.wave + ', ' + r.role + ') [' + r.status + (r.verified === false ? ', fact-check failed' : r.verified === true ? '' : ', fact-check unverified') + ']: ' + clip(r.summary, 300) }).join('\n'),
    'Gate results:\n' + gates.map(function (g) { return '- ' + g.gate + ': ' + g.verdict + ' — ' + clip(g.final.summary, 400) + (openIssueLines(g.final) === '' ? '' : '\n' + openIssueLines(g.final)) }).join('\n'),
    'For EVERY acceptance criterion decide met or unmet, verifying in the workspace by reading files and running only proven read-only inspection commands (such as git status, git diff, ls, cat, grep; never tests, builds, installs or commands that write files) and citing evidence. Then write .hackdev/PROGRESS.md: the progress ledger (tasks with status, criteria met/unmet, remaining work) a rerun resumes from.',
    isLastWave
      ? 'This is the last allowed wave: return followUpTasks as an empty list and describe remaining work in summary.'
      : 'If anything is unmet or unfinished (' + unfinished.length + ' unfinished tasks), propose at most ' + Math.min(args.maxTasks, FOLLOW_UP_CAP) + ' targeted followUpTasks for the next wave: new lowercase kebab-case ids, a role, precise description, disjoint ownedPaths, dependsOn only among the follow-ups, checkable acceptance, and in replaces the ids of earlier unfinished tasks each follow-up completes. Return an empty list when every criterion is met.',
    GROUNDING,
  ].join('\n\n'), forRole('planner', { label: 'Integrator (wave ' + wave + ')', phase: 'Integrator', schema: integratorSchema }))
  if (raw === null || typeof raw !== 'object') {
    const reason = 'the integrator failed or returned no report'
    log('Integrator failed: ' + reason)
    return { summary: '', criteria: [], followUps: [], error: reason }
  }
  if (!Array.isArray(raw.criteria)) {
    const reason = 'the integrator returned no acceptance criteria list'
    log('Integrator failed: ' + reason)
    return { summary: '', criteria: [], followUps: [], error: reason }
  }
  const criteria = raw.criteria
    .filter(function (c) { return c !== null && typeof c === 'object' && isText(c.criterion) })
    .slice(0, 40)
    .map(function (c) { return { criterion: clip(c.criterion, 300), met: c.met === true, evidence: clip(isText(c.evidence) ? c.evidence : '', 400) } })
  if (criteria.length === 0) {
    const reason = 'the integrator returned no usable acceptance criteria'
    log('Integrator failed: ' + reason)
    return { summary: clip(isText(raw.summary) ? raw.summary : '', 1200), criteria: [], followUps: [], error: reason }
  }
  let followUps = isLastWave || !Array.isArray(raw.followUpTasks) ? [] : raw.followUpTasks.slice(0, Math.min(args.maxTasks, FOLLOW_UP_CAP))
  if (followUps.length > 0) {
    const reserved = {}
    for (const t of allTasks) reserved[t.id] = true
    const errors = validateTasks(followUps, Math.min(args.maxTasks, FOLLOW_UP_CAP), reserved)
    if (errors.length > 0) { log('Integrator proposed an invalid follow-up wave: ' + errors.join('; ')); followUps = [] }
    else {
      const ordered = serializeOverlaps(followUps)
      if (ordered.length > 0) log('Integrator follow-ups with overlapping ownership serialized: ' + ordered.join(', '))
    }
  }
  return { summary: clip(isText(raw.summary) ? raw.summary : '', 1200), criteria: criteria, followUps: followUps }
}

// ------------------------------------------------------------------ Waves
let waveTasks = plan.tasks
let wave = 1
let gates = []
let criteria = []
let integration = null
let integrationError = undefined
let remainingBefore = Infinity
let stalled = false
for (;;) {
  for (const t of waveTasks) allTasks.push(t)
  const results = await runForge(waveTasks, wave)
  await factCheck(results, wave)
  for (const r of results) { allResults.push(r); resultById[r.id] = r }
  // A wave that finished nothing and changed no file leaves the gates nothing new to review.
  const produced = results.some(function (r) { return r.status === 'done' || r.filesChanged.length > 0 })
  if (produced || gates.length === 0) {
    const brief = gateBrief(results)
    // The gates are chosen once, when there is first something to review, and keep reviewing later waves.
    if (gateSelection === null) gateSelection = await chooseGates(brief, plannedGates)
    gates = await runGates(brief, gateSelection)
  } else log('Wave ' + wave + ' changed nothing; the gates keep their earlier verdicts')
  const isLastWave = wave >= args.maxWaves
  const rawIntegration = await integrate(gates, wave, isLastWave)
  if (rawIntegration === null || typeof rawIntegration !== 'object'
    || rawIntegration.error !== undefined || !Array.isArray(rawIntegration.criteria) || rawIntegration.criteria.length === 0) {
    integrationError = rawIntegration !== null && typeof rawIntegration === 'object' && isText(rawIntegration.error)
      ? rawIntegration.error
      : 'the integrator returned no usable acceptance criteria'
    criteria = []
    break
  }
  integration = rawIntegration
  criteria = integration.criteria
  if (integration.followUps.length === 0) break
  // A follow-up wave that left as much undone as the wave before it is not converging: stop instead of repeating it.
  const remaining = criteria.filter(function (c) { return !c.met }).length
    + allResults.filter(function (r) { return !taskSettled(r) }).length
  if (wave > 1 && remaining >= remainingBefore) { log('Wave ' + wave + ' made no progress; stopping the follow-up waves'); stalled = true; break }
  remainingBefore = remaining
  // The next wave: mark the unfinished tasks the follow-ups complete as replaced.
  for (const f of integration.followUps) {
    for (const id of textList(f.replaces)) if (resultById[id] !== undefined) resultById[id].replaced = true
    delete f.replaces
  }
  addNotes('integrator', [{ kind: 'decision', text: 'Wave ' + (wave + 1) + ' follows up on: ' + integration.followUps.map(function (f) { return f.id }).join(', ') }])
  waveTasks = integration.followUps
  wave += 1
}

const tasksOk = allResults.every(taskSettled)
const gatesOk = gatesPassed(gates)
const criteriaOk = integrationError === undefined && criteria.length > 0 && criteria.every(function (c) { return c.met })
const needsHuman = collectNeedsHuman(gates)
for (const r of allResults) for (const h of r.needsHuman) if (needsHuman.indexOf(h) < 0) needsHuman.push(h)

const report = {
  status: tasksOk && gatesOk && criteriaOk ? 'complete' : 'needs-attention',
  mission: missionText,
  planFallback: planFallback,
  plan: { summary: plan.summary, stack: plan.stack, requirements: plan.requirements, acceptanceCriteria: plan.acceptanceCriteria, complexity: isText(plan.complexity) ? plan.complexity : 'unsized' },
  waves: wave,
  stalled: stalled,
  tasks: allResults.map(function (r) {
    const out = { id: r.id, title: r.title, role: r.role, wave: r.wave, status: r.status, summary: r.summary, filesChanged: r.filesChanged, evidence: r.evidence, verified: r.verified, followUps: r.followUps, needsHuman: r.needsHuman }
    if (r.replaced === true) out.replaced = true
    if (typeof r.subtasks === 'number') out.subtasks = r.subtasks
    return out
  }),
  criteria: criteria,
  gates: gateSummaries(gates),
  needsHuman: needsHuman,
  memoryEntries: memory.entries.length,
}
if (gateSelection !== null) report.gateSelection = selectionSummary(gateSelection)
if (integrationError !== undefined) report.integrationError = integrationError
report.recorded = await chronicle(report)
return report
`

/** Gates only: review-fix-verify the current workspace after edits made outside the pipeline. */
export const HACKDEV_REVIEW_SCRIPT = LIBRARY + String.raw`
const brief = !isText(args.focus) ? 'Review the whole workspace as it currently stands.' : 'Focus of this review: ' + clip(args.focus, 2000)
const gateSelection = await chooseGates(brief, null)
const gates = await runGates(brief, gateSelection)
const needsHuman = collectNeedsHuman(gates)
const report = {
  status: gatesPassed(gates) ? 'complete' : 'needs-attention',
  mission: clip(args.mission, 6000),
  planFallback: false,
  plan: { summary: 'Gate-only review', stack: '', requirements: [], acceptanceCriteria: [] },
  waves: 1,
  tasks: [],
  criteria: [],
  gates: gateSummaries(gates),
  needsHuman: needsHuman,
  memoryEntries: memory.entries.length,
  gateSelection: selectionSummary(gateSelection),
}
report.recorded = await chronicle(report)
return report
`

/** The Sentinel Gates phase as the progress UI describes it. */
const GATES_PHASE_DETAIL = 'Only the gates the work needs (verifier, quality/UX with screenshots, security, and custom gates the lead agent or planner adds); several gates audit in parallel and fix one after the other; regression pass when they changed code.'

/** Meta identity blocks for the engine's validation and progress UI. */
export const HACKDEV_META = {
  name: 'hackdev-mission',
  description: 'Plan a specialist team, build in parallel waves, fact-check, then pass the review gates the work needs.',
  phases: [
    { title: "Shogun's Council", detail: 'Requirements analyst and codebase scout (project map) feed the planner, which sizes the team.' },
    { title: 'Forge', detail: 'Specialist builders run a dependency graph behind a concurrency cap, sharing a blackboard; unfinished tasks are re-split.' },
    { title: 'Fact-check', detail: 'Claimed files and evidence are re-verified; unverifiable work is downgraded.' },
    { title: 'Sentinel Gates', detail: GATES_PHASE_DETAIL },
    { title: 'Integrator', detail: 'Every acceptance criterion is checked; unmet criteria start the next wave.' },
    { title: 'Chronicle', detail: 'Run report, progress ledger and long-term memory written to .hackdev/.' },
  ],
}

/** Meta identity block of the gate-only review script. */
export const HACKDEV_REVIEW_META = {
  name: 'hackdev-review',
  description: 'Run the Sentinel Gates the current workspace needs: chosen by the lead agent or a gate selector, plus custom gates.',
  phases: [
    { title: 'Sentinel Gates', detail: GATES_PHASE_DETAIL },
    { title: 'Chronicle', detail: 'Run report and long-term memory written to .hackdev/.' },
  ],
}
