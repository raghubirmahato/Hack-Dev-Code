/** Parent-facing markdown rendering and bounded Web presentation payload of a Hack Dev Code run report. */

import type { JsonValue } from '@hackdevcode/dsh-util-values'

/** One task (or swarm worker) of a run. */
export interface HackDevTask {
  id: string
  title: string
  status: 'done' | 'partial' | 'blocked' | 'failed' | 'skipped'
  summary: string
  filesChanged: string[]
  evidence: string[]
  followUps: string[]
  needsHuman: string[]
  /** Specialist role the planner assigned. */
  role?: string
  /** Wave the task ran in (1 for the initial plan). */
  wave?: number
  /** Fact-check outcome: true verified, false failed, null/absent not checked. */
  verified?: boolean | null
  /** A later-wave follow-up task completed this unfinished task. */
  replaced?: boolean
  /** Number of subtasks the task was re-split into after it did not finish. */
  subtasks?: number
}

/** One screenshot a gate captured and viewed. */
export interface HackDevUiEvidence {
  viewport: string
  artifact: string
  observation: string
}

/** One gate (or swarm verifier) with its verdict, checks and issues. */
export interface HackDevGate {
  gate: string
  verdict: 'pass' | 'fail'
  rounds: number
  fixedIssues: number
  summary: string
  checks: { name: string; outcome: 'pass' | 'fail' | 'skipped'; detail: string }[]
  issues: { severity: 'critical' | 'high' | 'medium' | 'low'; title: string; status: 'fixed' | 'open' | 'deferred' }[]
  hasUi: boolean
  uiVerified: boolean
  /** Screenshots the gate captured and actually viewed. */
  uiEvidence?: HackDevUiEvidence[]
  limitations: string[]
}

/** One acceptance criterion as the integrator judged it. */
export interface HackDevCriterion {
  criterion: string
  met: boolean
  evidence: string
}

/** One post on a swarm's shared message board. */
export interface HackDevPost {
  n: number
  round: number
  from: string
  to: string[]
  kind: string
  text: string
}

/** One member of a swarm. */
export interface HackDevMember {
  name: string
  kind: 'coordinator' | 'worker' | 'verifier'
  role: string
  /** The model the member was pinned to; '' when it inherited the conversation's model. */
  model: string
  /** Turns the member took. */
  rounds: number
}

/** The swarm a `hackdev_swarm` run formed, with its message board. */
export interface HackDevSwarm {
  name: string
  rounds: number
  /** The monitor ended the swarm because it went quiet before finishing. */
  stalled: boolean
  members: HackDevMember[]
  /** Posts made over the whole run. */
  posts: number
  /** The newest posts, oldest first. */
  board: HackDevPost[]
}

/** The whole result of a mission, swarm or review run. */
export interface HackDevReport {
  status: 'complete' | 'needs-attention'
  mission: string
  planFallback: boolean
  plan: { summary: string; stack: string; requirements: string[]; acceptanceCriteria: string[]; complexity?: string }
  /** Number of build waves the run used. */
  waves?: number
  tasks: HackDevTask[]
  /** Acceptance criteria as judged by the integrator. */
  criteria?: HackDevCriterion[]
  gates: HackDevGate[]
  needsHuman: string[]
  memoryEntries: number
  recorded?: boolean
  /** The follow-up waves stopped early because a wave made no progress. */
  stalled?: boolean
  /** Present for a swarm run. */
  swarm?: HackDevSwarm
  /** Which gates ran, who chose them and why; absent when no gate stage ran. */
  gateSelection?: HackDevGateSelection
  /** Why the integrator's acceptance-criteria check is missing or unusable; absent on success. */
  integrationError?: string
}

/** The gates one run chose to need. */
export interface HackDevGateSelection {
  /** Who chose: the lead agent, the planner, the gate selector, or the default of every built-in gate. */
  source: string
  /** Why these gates. */
  reason: string
  /** The gates chosen, in the order they ran. */
  gates: string[]
}

const TRUNCATION_NOTICE = '\n… [truncated]'

/**
 * Bound complete parent-facing text, including its truncation marker.
 * @param text - the text.
 * @param maxChars - its largest allowed length.
 * @returns the text, cut with a marker when it was longer.
 */
export function boundText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATION_NOTICE.length) return TRUNCATION_NOTICE.slice(0, maxChars)
  return `${text.slice(0, maxChars - TRUNCATION_NOTICE.length)}${TRUNCATION_NOTICE}`
}

const MARK = { pass: 'PASS', fail: 'FAIL', skipped: 'SKIP' } as const

/** Whether an unfinished task still needs a human: a later follow-up that replaced it settles it. */
function isUnfinished(task: HackDevTask): boolean {
  return task.status !== 'done' && task.replaced !== true
}

function taskLine(t: HackDevTask): string {
  let verifiedTag: string | undefined
  if (t.verified === true) verifiedTag = 'fact-checked'
  else if (t.verified === false) verifiedTag = 'fact-check FAILED'
  const tags = [
    t.status,
    t.role,
    t.wave !== undefined && t.wave > 1 ? `wave ${t.wave}` : undefined,
    verifiedTag,
    t.subtasks !== undefined ? `split into ${t.subtasks}` : undefined,
    t.replaced === true ? 'replaced by a follow-up' : undefined,
  ].filter((tag): tag is string => tag !== undefined)
  return `- ${t.id} [${tags.join(', ')}] ${t.title} — ${t.evidence.length} evidence item(s), ${t.filesChanged.length} file(s)`
}

/**
 * Render the report; open issues, unmet criteria and human-approval items come first so truncation never hides them.
 * @param report - the run's report.
 * @param maxChars - the largest text returned to the lead agent.
 * @returns the report as text.
 */
export function renderReport(report: HackDevReport, maxChars: number): string {
  const lines: string[] = []
  const swarm = report.swarm
  lines.push(`Hack Dev Code ${swarm === undefined ? 'run' : `swarm "${swarm.name}"`}: ${report.status === 'complete' ? 'COMPLETE' : 'NEEDS ATTENTION'}`)
  const open = report.gates.flatMap(g => g.issues.filter(i => i.status === 'open').map(i => `[${i.severity}] ${i.title} (${g.gate})`))
  const deferred = report.gates.flatMap(g => g.issues.filter(i => i.status === 'deferred').map(i => `[${i.severity}] ${i.title} (${g.gate})`))
  const unfinished = report.tasks.filter(isUnfinished)
  const unmet = (report.criteria ?? []).filter(c => !c.met)
  if (open.length > 0 || deferred.length > 0 || unfinished.length > 0 || unmet.length > 0
    || report.needsHuman.length > 0 || report.integrationError !== undefined) {
    lines.push('', 'Needs attention:')
    if (report.integrationError !== undefined) lines.push(`- integrator did not verify the acceptance criteria: ${report.integrationError}`)
    for (const t of unfinished) lines.push(`- task ${t.id} is ${t.status}: ${t.summary}`)
    for (const c of unmet) lines.push(`- unmet acceptance criterion: ${c.criterion}${c.evidence === '' ? '' : ` (${c.evidence})`}`)
    for (const o of open) lines.push(`- open issue ${o}`)
    for (const d of deferred) lines.push(`- deferred for human decision ${d}`)
    for (const h of report.needsHuman) lines.push(`- needs human approval: ${h}`)
  }
  const complexity = report.plan.complexity === undefined ? '' : ` [${report.plan.complexity}]`
  lines.push('', `Plan${complexity}: ${report.plan.summary}${report.planFallback ? ' (planner fell back to a single task)' : ''}`)
  if (report.plan.stack !== '') lines.push(`Stack: ${report.plan.stack}`)
  if (swarm !== undefined) {
    lines.push(`Swarm: ${swarm.members.filter(m => m.kind === 'worker').length} worker(s), ${swarm.members.filter(m => m.kind === 'verifier').length} verifier(s), ${swarm.rounds} round(s), ${swarm.posts} post(s) on the board${swarm.stalled ? '; the monitor stopped it because it went quiet before finishing' : ''}`)
    lines.push(`Members: ${swarm.members.map(m => `@${m.name}${m.model === '' ? '' : ` (${m.model})`}`).join(', ')}`)
  } else if (report.waves !== undefined && report.waves > 1) {
    lines.push(`Waves: ${report.waves} (follow-up waves closed unmet acceptance criteria)${report.stalled === true ? '; stopped early because the last wave made no progress' : ''}`)
  }
  if (report.tasks.length > 0) {
    lines.push('', `Tasks (${report.tasks.filter(t => t.status === 'done').length}/${report.tasks.length} done):`)
    for (const t of report.tasks) lines.push(taskLine(t))
  }
  const criteria = report.criteria ?? []
  if (criteria.length > 0) {
    lines.push('', `Acceptance criteria (${criteria.filter(c => c.met).length}/${criteria.length} met):`)
    for (const c of criteria) lines.push(`- ${c.met ? 'MET' : 'UNMET'} ${c.criterion}`)
  }
  lines.push('', 'Gates:')
  const selection = report.gateSelection
  if (selection !== undefined) {
    const chosen = selection.gates.length === 0 ? 'none needed' : selection.gates.join(', ')
    lines.push(`- chosen by the ${selection.source}: ${chosen}${selection.reason === '' ? '' : ` (${clipText(selection.reason, 400)})`}`)
  }
  for (const g of report.gates) {
    const passed = g.checks.filter(c => c.outcome === 'pass').length
    lines.push(`- ${g.gate}: ${g.verdict.toUpperCase()} after ${g.rounds} round(s); ${g.fixedIssues} issue(s) fixed; ${passed}/${g.checks.length} checks passed`)
    lines.push(`  ${g.summary}`)
    for (const c of g.checks.slice(0, 8)) lines.push(`  ${MARK[c.outcome]} ${c.name}`)
    if (g.hasUi) {
      const shots = g.uiEvidence ?? []
      lines.push(`  UI ${g.uiVerified ? `was exercised visually (${shots.length} screenshot(s) viewed)` : 'was NOT visually exercised'}`)
      for (const s of shots.slice(0, 4)) lines.push(`  screenshot ${s.viewport} ${s.artifact}: ${s.observation}`)
    }
    for (const l of g.limitations) lines.push(`  limitation: ${l}`)
  }
  if (swarm !== undefined && swarm.board.length > 0) {
    const shown = swarm.board.slice(-12)
    lines.push('', `Message board (last ${shown.length} of ${swarm.posts} posts; the whole board is in .hackdev/swarm/BOARD.md):`)
    for (const p of shown) lines.push(`- #${p.n} @${p.from} -> ${p.to.map(t => `@${t}`).join(' ')} (${p.kind}): ${clipText(p.text, 200)}`)
  }
  lines.push('', `Shared memory entries: ${report.memoryEntries}. Run record ${report.recorded === true ? 'written to' : 'could NOT be written to'} .hackdev/RUN_REPORT.md, .hackdev/PROGRESS.md and .hackdev/MEMORY.md.`)
  return boundText(lines.join('\n'), maxChars)
}

/** Version of the persisted presentation payload the Web card narrows. */
export const PRESENTATION_VERSION = 3

function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function clipList(items: readonly string[], count: number, max: number): string[] {
  return items.slice(0, count).map(item => clipText(item, max))
}

/**
 * Project a report into the bounded JSON persisted with the tool result for
 * Web presenters. Counts stay exact while lists and strings are clipped, so one
 * large run cannot bloat the session log.
 * @param report - the run's report.
 * @returns the payload the card narrows.
 */
export function compactReport(report: HackDevReport): JsonValue {
  const criteria = report.criteria ?? []
  return {
    v: PRESENTATION_VERSION,
    status: report.status,
    planFallback: report.planFallback,
    plan: { summary: clipText(report.plan.summary, 400), stack: clipText(report.plan.stack, 200) },
    waves: report.waves ?? 1,
    tasks: report.tasks.slice(0, 40).map(t => ({
      id: clipText(t.id, 40),
      title: clipText(t.title, 120),
      status: t.status,
      summary: clipText(t.summary, 240),
      files: t.filesChanged.length,
      evidence: clipList(t.evidence, 2, 160),
      evidenceCount: t.evidence.length,
      role: clipText(t.role ?? '', 24),
      wave: t.wave ?? 1,
      verified: t.verified ?? null,
      replaced: t.replaced === true,
    })),
    criteria: criteria.slice(0, 20).map(c => ({ criterion: clipText(c.criterion, 200), met: c.met, evidence: clipText(c.evidence, 160) })),
    criteriaCount: criteria.length,
    gates: report.gates.slice(0, 8).map(g => ({
      gate: clipText(g.gate, 80),
      verdict: g.verdict,
      rounds: g.rounds,
      fixedIssues: g.fixedIssues,
      summary: clipText(g.summary, 400),
      checks: g.checks.slice(0, 12).map(c => ({ name: clipText(c.name, 100), outcome: c.outcome, detail: clipText(c.detail, 120) })),
      checkCount: g.checks.length,
      issues: g.issues.slice(0, 16).map(i => ({ severity: i.severity, title: clipText(i.title, 180), status: i.status })),
      issueCount: g.issues.length,
      hasUi: g.hasUi,
      uiVerified: g.uiVerified,
      screenshots: (g.uiEvidence ?? []).slice(0, 4).map(s => ({
        viewport: clipText(s.viewport, 40),
        artifact: clipText(s.artifact, 160),
        observation: clipText(s.observation, 200),
      })),
      screenshotCount: (g.uiEvidence ?? []).length,
      limitations: clipList(g.limitations, 4, 180),
    })),
    needsHuman: clipList(report.needsHuman, 10, 200),
    memoryEntries: report.memoryEntries,
    recorded: report.recorded === true,
    stalled: report.stalled === true,
    ...report.swarm === undefined
      ? {}
      : {
        swarm: {
          name: clipText(report.swarm.name, 60),
          rounds: report.swarm.rounds,
          stalled: report.swarm.stalled,
          members: report.swarm.members.slice(0, 32).map(m => ({
            name: clipText(m.name, 40), kind: m.kind, role: clipText(m.role, 24), model: clipText(m.model, 60), rounds: m.rounds,
          })),
          posts: report.swarm.posts,
          board: report.swarm.board.slice(-60).map(p => ({
            n: p.n, round: p.round, from: clipText(p.from, 40), to: clipList(p.to, 6, 40),
            kind: clipText(p.kind, 16), text: clipText(p.text, 320),
          })),
        },
      },
  }
}

/** One post on a roundtable's shared board. */
export interface RoundtablePost {
  readonly n: number
  readonly round: number
  readonly from: string
  readonly to: readonly string[]
  readonly kind: string
  readonly ref: number | null
  readonly text: string
}

/** The result of a `hackdev_roundtable` run: the agreed answer, how the discussion went, and its board. */
export interface RoundtableReport {
  readonly kind: 'roundtable'
  readonly question: string
  readonly answer: string
  readonly confidence: number
  /** Whether the captain ended the discussion on agreement rather than on the round limit. */
  readonly consensus: boolean
  readonly agreed: readonly string[]
  readonly disputes: readonly { readonly topic: string; readonly resolution: string }[]
  readonly dissent: readonly string[]
  readonly openQuestions: readonly string[]
  readonly rounds: number
  readonly summaries: readonly string[]
  readonly members: readonly { readonly name: string; readonly angle: string; readonly confidence: number | null }[]
  readonly posts: number
  readonly board: readonly RoundtablePost[]
}

/**
 * Render a roundtable result for the calling model: the answer first, then what was agreed and disputed, the
 * members, and the newest board posts that fit.
 * @param report - the roundtable result.
 * @param maxChars - budget for the whole text.
 * @returns the text.
 */
export function renderRoundtable(report: RoundtableReport, maxChars: number): string {
  const percent = Math.round(report.confidence * 100)
  const lines = [
    `# Roundtable answer (confidence ${String(percent)}%, ${report.consensus ? 'agreed' : 'round limit reached'} after ${String(report.rounds)} round${report.rounds === 1 ? '' : 's'})`,
    '',
    report.answer,
  ]
  const section = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push('', `## ${title}`, ...items.map(item => `- ${item}`))
  }
  section('Agreed', report.agreed)
  section('Disputes and how they were resolved', report.disputes.map(d => `${d.topic}: ${d.resolution}`))
  section('Dissent', report.dissent)
  section('Open questions', report.openQuestions)
  lines.push('', '## Members', report.members.map(m => `@${m.name} (${m.angle}${m.confidence === null ? '' : `, ${String(Math.round(m.confidence * 100))}%`})`).join(', '))
  const head = lines.join('\n')
  const board: string[] = []
  let used = head.length + 40
  for (const post of [...report.board].reverse()) {
    const line = `#${String(post.n)} [r${String(post.round)}] @${post.from} -> ${post.to.map(t => `@${t}`).join(' ')} (${post.kind}${post.ref === null ? '' : ` on #${String(post.ref)}`}): ${post.text}`
    if (used + line.length + 1 > maxChars) break
    used += line.length + 1
    board.unshift(line)
  }
  const text = board.length === 0 ? head : `${head}\n\n## Board (${String(board.length)} of ${String(report.posts)} posts)\n${board.join('\n')}`
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n…[truncated]`
}
