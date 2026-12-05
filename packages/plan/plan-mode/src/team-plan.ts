/**
 * Run an accepted plan as a team: each `##` section of the plan becomes one shared Team task, in order, and a
 * `Depends on:` line inside a section makes it wait for the earlier sections it names. Sections with no dependency
 * are ready at once, so teammates can work on them in parallel.
 */

import type { Agent } from '@hackdevcode/dsh-agent'
import type { TeamService, TeamTaskId } from '@hackdevcode/dsh-agent-team'

/** The review option that approves the plan to be carried out by a team. */
export const RUN_AS_TEAM_LABEL = 'Run as team'

/** Fewest sections a plan needs before running it as a team is offered. */
export const MIN_TEAM_SECTIONS = 2

/** Most sections turned into tasks; a longer plan is better split before it is run as a team. */
export const MAX_TEAM_SECTIONS = 24

/** Team limits on a task's text. */
const MAX_SUBJECT = 200
const MAX_DESCRIPTION = 16_384

/** One `##` section of a plan, ready to become a task. */
export interface PlanSection {
  /** The heading text, as the task's subject. */
  readonly subject: string
  /** The section body, as the task's description; the subject when the body is empty. */
  readonly description: string
  /** Earlier sections this one waits for, by position from 0. */
  readonly dependsOn: readonly number[]
}

/** A task created for one section. */
export interface PlannedTask {
  readonly id: TeamTaskId
  readonly subject: string
  readonly blockedBy: readonly TeamTaskId[]
}

const HEADING = /^##(?!#)\s+(.+?)\s*#*\s*$/u
const DEPENDS = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:depends on|blocked by|after)(?:\*\*)?\s*:(?:\*\*)?\s*(.+)$/iu

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** A heading as a comparison key: lower case, without a leading number such as `1.` or `Step 2:`. */
function key(heading: string): string {
  return heading.toLowerCase().replace(/^(?:step\s+)?\d+[.):]?\s*/u, '').replace(/[`*_]/gu, '').trim()
}

/**
 * Resolve one name from a `Depends on:` line to an earlier section: its number as written in the plan (`1`, `#2`,
 * `step 3`), or its heading, whole or as a prefix. A later section, the section itself, or no match is ignored, so a
 * dependency can never form a cycle.
 */
function resolveReference(reference: string, headings: readonly string[], before: number): number | undefined {
  const cleaned = reference.replace(/[`*_.]/gu, '').trim().replace(/^(?:step|section|#)\s*/iu, '').trim()
  if (cleaned === '' || /^(?:none|nothing|-|n\/a)$/iu.test(cleaned)) return undefined
  if (/^\d+$/u.test(cleaned)) {
    const index = Number(cleaned) - 1
    return index >= 0 && index < before ? index : undefined
  }
  const wanted = key(cleaned)
  if (wanted === '') return undefined
  for (let index = 0; index < before; index += 1) {
    const heading = key(headings[index] ?? '')
    if (heading === wanted || heading.startsWith(wanted) || wanted.startsWith(heading)) return index
  }
  return undefined
}

/**
 * Split a plan into its `##` sections. Text before the first `##` heading (the `#` title and the overview) belongs to
 * no task. A line `Depends on: 1, Design the schema` (also `Blocked by:` or `After:`) names the earlier sections a
 * section waits for, by number or heading; it is removed from the description.
 * @param markdown - the reviewed plan.
 * @returns its sections in order; empty when it has none.
 */
export function planSections(markdown: string): PlanSection[] {
  const raw: { heading: string; lines: string[] }[] = []
  let fence = false
  for (const line of markdown.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) fence = !fence
    const heading = fence ? null : HEADING.exec(line)
    if (heading?.[1] !== undefined) raw.push({ heading: heading[1].trim(), lines: [] })
    else raw.at(-1)?.lines.push(line)
  }
  const headings = raw.map(section => section.heading)
  return raw.map((section, index) => {
    const dependsOn = new Set<number>()
    const body: string[] = []
    for (const line of section.lines) {
      const match = DEPENDS.exec(line)
      if (match?.[1] === undefined) {
        body.push(line)
        continue
      }
      for (const reference of match[1].split(/,|;|\band\b/iu)) {
        const resolved = resolveReference(reference, headings, index)
        if (resolved !== undefined) dependsOn.add(resolved)
      }
    }
    const subject = clip(section.heading.replace(/[`*_]/gu, ''), MAX_SUBJECT)
    const description = body.join('\n').trim()
    return { subject, description: clip(description === '' ? subject : description, MAX_DESCRIPTION), dependsOn: [...dependsOn].sort((a, b) => a - b) }
  })
}

/**
 * Whether a plan can be offered to run as a team.
 * @param sections - the plan's sections.
 * @returns true for 2 to 24 sections.
 */
export function runnableAsTeam(sections: readonly PlanSection[]): boolean {
  return sections.length >= MIN_TEAM_SECTIONS && sections.length <= MAX_TEAM_SECTIONS
}

/**
 * Turn Team mode on for the caller's tree and create one task per section, in order, each blocked by the tasks of the
 * sections it depends on.
 * @param team - the Team service.
 * @param agent - the root agent whose plan was approved.
 * @param sections - the plan's sections.
 * @param signal - cancellation before each task is created.
 * @returns the created tasks in plan order.
 * @throws the Team service's error; tasks created before it stay on the board.
 */
export async function createPlanTasks(
  team: Pick<TeamService, 'isEnabled' | 'setEnabled' | 'createTask'>, agent: Agent, sections: readonly PlanSection[], signal?: AbortSignal,
): Promise<PlannedTask[]> {
  if (!team.isEnabled(agent)) await team.setEnabled(agent, true, signal)
  const created: PlannedTask[] = []
  for (const section of sections) {
    const blockedBy = section.dependsOn.map(index => created[index]?.id).filter(id => id !== undefined)
    const task = await team.createTask(agent, {
      subject: section.subject,
      description: section.description,
      ...blockedBy.length === 0 ? {} : { blockedBy },
    }, signal)
    created.push({ id: task.id, subject: task.subject, blockedBy })
  }
  return created
}

/**
 * The tool result text after a plan was approved to run as a team.
 * @param tasks - the created tasks in plan order.
 * @returns guidance naming the ready tasks to start now and the blocked ones to start later.
 */
export function teamRunText(
  tasks: readonly { readonly id: string; readonly subject: string; readonly blockedBy: readonly string[] }[],
): string {
  const ready = tasks.filter(task => task.blockedBy.length === 0)
  const blocked = tasks.filter(task => task.blockedBy.length > 0)
  const line = (task: typeof tasks[number]): string =>
    `- ${task.id}: ${task.subject}${task.blockedBy.length === 0 ? '' : ` (after ${task.blockedBy.join(', ')})`}`
  return [
    `Plan approved to run as a team; plan mode exited. Team mode is on and the plan's ${String(tasks.length)} sections are tasks on the Team board:`,
    ...tasks.map(line),
    `Start one subagent for each ready task now, all in the same step so they work in parallel (${ready.map(task => task.id).join(', ')}). `
    + 'Tell each one its task id, to claim it, carry it out and complete it.'
    + (blocked.length === 0 ? '' : ' Start a blocked task\'s subagent only when the tasks it waits for are completed.')
    + ' Then wait for them, check the combined result, and report.',
  ].join('\n')
}
