import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import type { Agent } from '@hackdevcode/dsh-agent'
import type { TeamTaskId, TeamTaskView } from '@hackdevcode/dsh-agent-team'
import { createPlanTasks, MAX_TEAM_SECTIONS, planSections, runnableAsTeam, teamRunText } from '../src/team-plan.ts'

describe('planSections', () => {
  it('splits on second-level headings and leaves the title and overview out', () => {
    const sections = planSections([
      '# Add exports',
      'Overview that belongs to no task.',
      '## 1. Design the schema',
      'Write the schema file.',
      '### Detail',
      'Still part of the first section.',
      '## Build the CSV writer',
      '',
      '## Wire the command ##',
    ].join('\n'))
    expect(sections.map(section => section.subject)).toEqual(['1. Design the schema', 'Build the CSV writer', 'Wire the command'])
    expect(sections[0]?.description).toBe('Write the schema file.\n### Detail\nStill part of the first section.')
    // An empty body falls back to the heading.
    expect(sections[1]?.description).toBe('Build the CSV writer')
    expect(sections.every(section => section.dependsOn.length === 0)).toBe(true)
  })

  it('ignores headings inside code fences', () => {
    const sections = planSections('## One\n```md\n## not a section\n```\n## Two\nbody')
    expect(sections.map(section => section.subject)).toEqual(['One', 'Two'])
    expect(sections[0]?.description).toContain('## not a section')
  })

  it('resolves dependencies by number or heading, earlier sections only, and removes the line', () => {
    const sections = planSections([
      '## 1. Design the schema',
      'schema',
      '## 2. Build the writer',
      'Depends on: 1',
      '## 3. Wire the command',
      '- **Blocked by:** step 2, design the schema',
      '## 4. Docs',
      'After: #4, 9, Wire the command, nothing',
    ].join('\n'))
    expect(sections.map(section => section.dependsOn)).toEqual([[], [0], [0, 1], [2]])
    expect(sections[1]?.description).toBe('2. Build the writer')
    expect(sections[3]?.description).not.toContain('After')
  })

  it('offers a team for 2 through the maximum sections', () => {
    const many = (count: number) => planSections(Array.from({ length: count }, (_, index) => `## Step ${String(index)}`).join('\n'))
    expect(runnableAsTeam(many(1))).toBe(false)
    expect(runnableAsTeam(many(2))).toBe(true)
    expect(runnableAsTeam(many(MAX_TEAM_SECTIONS))).toBe(true)
    expect(runnableAsTeam(many(MAX_TEAM_SECTIONS + 1))).toBe(false)
  })

  it('clips a long heading to the Team subject limit', () => {
    const [section] = planSections(`## ${'x'.repeat(300)}`)
    expect(section?.subject).toHaveLength(200)
    expect(section?.subject.endsWith('…')).toBe(true)
  })
})

describe('createPlanTasks', () => {
  function fakeTeam(enabled: boolean) {
    let next = 0
    const team = {
      isEnabled: vi.fn(() => enabled),
      setEnabled: vi.fn(() => Promise.resolve()),
      createTask: vi.fn((_agent: Agent, request: { subject: string }) => Promise.resolve({
        id: brandString<TeamTaskId>(`task-${String(++next)}`), subject: request.subject,
      } as TeamTaskView)),
    }
    return team
  }
  const agent = { id: 'lead' } as Agent

  it('turns Team on and creates tasks in order with their blockers', async () => {
    const team = fakeTeam(false)
    const tasks = await createPlanTasks(team, agent, planSections('## A\n## B\n## C\nDepends on: 1, 2'))
    expect(team.setEnabled).toHaveBeenCalledWith(agent, true, undefined)
    expect(tasks).toEqual([
      { id: 'task-1', subject: 'A', blockedBy: [] },
      { id: 'task-2', subject: 'B', blockedBy: [] },
      { id: 'task-3', subject: 'C', blockedBy: ['task-1', 'task-2'] },
    ])
    expect(team.createTask.mock.calls[0]?.[1]).toEqual({ subject: 'A', description: 'A' })
    expect(team.createTask.mock.calls[2]?.[1]).toMatchObject({ blockedBy: ['task-1', 'task-2'] })
  })

  it('leaves Team mode alone when it is already on', async () => {
    const team = fakeTeam(true)
    await createPlanTasks(team, agent, planSections('## A\n## B'))
    expect(team.setEnabled).not.toHaveBeenCalled()
  })
})

describe('teamRunText', () => {
  it('names the ready tasks to start in parallel and the blocked ones', () => {
    const text = teamRunText([
      { id: 't1', subject: 'A', blockedBy: [] },
      { id: 't2', subject: 'B', blockedBy: [] },
      { id: 't3', subject: 'C', blockedBy: ['t1'] },
    ])
    expect(text).toContain('- t3: C (after t1)')
    expect(text).toContain('in parallel (t1, t2)')
    expect(text).toContain('Start a blocked task')
  })
})
