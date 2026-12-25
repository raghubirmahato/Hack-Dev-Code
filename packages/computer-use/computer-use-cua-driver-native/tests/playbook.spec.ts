import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'
import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import ToolRuntime from '@hackdevcode/dsh-tools'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { MemorySessionDataService } from '@hackdevcode/dsh-agent-loop-testkit'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import { registerDisplayTools } from '../src/displays.ts'
import type { DisplayBackend, ElementPatternAction, SequenceStep, WindowInfo } from '../src/displays.ts'
import {
  defaultPlaybooksDir,
  extractPlaceholders,
  parseStoredPlaybook,
  PLAYBOOK_DIR_NAME,
  PLAYBOOK_MAX_BYTES,
  PLAYBOOK_MAX_STEPS,
  savePlaybook,
  substitutePlaybookSteps,
  validatePlaybookName,
  validatePlaybookSteps,
} from '../src/playbook.ts'

describe('playbook helpers (src/playbook.ts)', () => {
  it('validates playbook names strictly', () => {
    expect(validatePlaybookName('open-notes_1')).toBe('open-notes_1')
    expect(validatePlaybookName('A'.repeat(64))).toBe('A'.repeat(64))

    for (const bad of ['', ' ', '../evil', 'a/b', 'a\\b', 'my playbook', 'note.json', 'A'.repeat(65)]) {
      expect(() => validatePlaybookName(bad)).toThrow(/invalid playbook name/u)
    }
  })

  it('extracts and substitutes placeholders across step and expect string fields literally', () => {
    const steps: SequenceStep[] = [
      { action: 'open', target: 'https://example.com/{{slug}}' },
      { action: 'type', title: '{{win}}', text: 'Price: {{price}}', expect: { text: '{{price}}', in: '{{win}}' } },
      { action: 'keys', title: '{{win}}', keys: '{{shortcut}}' },
      { action: 'element', element_action: 'invoke', title: '{{win}}', name: '{{btn}}' },
    ]
    expect(extractPlaceholders(steps)).toEqual(['slug', 'price', 'win', 'shortcut', 'btn'])

    // Verify `$&` and `$1` in values are substituted literally rather than treated as regex backreferences.
    const substituted = substitutePlaybookSteps(steps, ['slug', 'win', 'price', 'shortcut', 'btn'], {
      slug: 'docs',
      win: 'Editor',
      price: '$& $1 100',
      shortcut: 'ctrl+s',
      btn: 'Save',
    })
    expect(substituted).toEqual([
      { action: 'open', target: 'https://example.com/docs' },
      { action: 'type', title: 'Editor', text: 'Price: $& $1 100', expect: { text: '$& $1 100', in: 'Editor' } },
      { action: 'keys', title: 'Editor', keys: 'ctrl+s' },
      { action: 'element', element_action: 'invoke', title: 'Editor', name: 'Save' },
    ])
  })

  it('refuses missing, unknown, and non-string parameter values', () => {
    const steps: SequenceStep[] = [{ action: 'type', text: '{{greeting}} {{who}}' }]
    expect(() => substitutePlaybookSteps(steps, ['greeting', 'who'], { greeting: 'hi' }))
      .toThrow(/missing required parameter: who/u)
    expect(() => substitutePlaybookSteps(steps, ['greeting', 'who'], { greeting: 'hi', who: 'ada', extra: 'nope' }))
      .toThrow(/unknown parameter: extra/u)
    expect(() => substitutePlaybookSteps(steps, ['greeting', 'who'], { greeting: 'hi', who: 42 }))
      .toThrow(/parameter "who" must be a string/u)
    expect(() => substitutePlaybookSteps([{ action: 'keys', keys: 'enter' }], [], { unexpected: 'x' }))
      .toThrow(/takes no parameters/u)
  })

  it('enforces step count and serialized byte size caps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-playbooks-cap-'))
    try {
      const tooMany: SequenceStep[] = Array.from({ length: PLAYBOOK_MAX_STEPS + 1 }, () => ({ action: 'sleep', ms: 50 }))
      await expect(savePlaybook(dir, { name: 'too-many', steps: tooMany }))
        .rejects.toThrow(/at most 30 steps/u)

      const hugeText = 'x'.repeat(PLAYBOOK_MAX_BYTES)
      await expect(savePlaybook(dir, { name: 'too-big', steps: [{ action: 'type', text: hugeText }] }))
        .rejects.toThrow(/limit is 65536 bytes/u)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns undefined when parsing malformed or mismatched stored playbooks', () => {
    expect(parseStoredPlaybook('{not json')).toBeUndefined()
    expect(parseStoredPlaybook(JSON.stringify({ name: 'ok', description: '', params: [], steps: [] }))).toBeUndefined()
    expect(parseStoredPlaybook(JSON.stringify({
      name: 'other',
      description: '',
      params: [],
      steps: [{ action: 'sleep', ms: 50 }],
      savedAt: '2026-01-01T00:00:00.000Z',
    }), 'expected')).toBeUndefined()
    expect(parseStoredPlaybook(JSON.stringify({
      name: 'undeclared',
      description: '',
      params: [],
      steps: [{ action: 'type', text: '{{missing}}' }],
      savedAt: '2026-01-01T00:00:00.000Z',
    }), 'undeclared')).toBeUndefined()
    expect(parseStoredPlaybook(' '.repeat(PLAYBOOK_MAX_BYTES + 1))).toBeUndefined()
  })

  it('resolves the default playbooks directory under DSH_HOME', () => {
    const prevDsh = process.env.DSH_HOME
    const prevHack = process.env.HACKDEVCODE_HOME
    try {
      delete process.env.HACKDEVCODE_HOME
      process.env.DSH_HOME = join(tmpdir(), 'custom-dsh-home')
      expect(defaultPlaybooksDir()).toBe(join(tmpdir(), 'custom-dsh-home', PLAYBOOK_DIR_NAME))
    } finally {
      if (prevDsh === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDsh
      if (prevHack === undefined) delete process.env.HACKDEVCODE_HOME
      else process.env.HACKDEVCODE_HOME = prevHack
    }
  })
})

describe('desktop_playbook tool', () => {
  let ctx: Context
  let playbooksDir: string

  beforeEach(async () => {
    playbooksDir = await mkdtemp(join(tmpdir(), 'dsh-playbooks-tool-'))
    ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    await rm(playbooksDir, { recursive: true, force: true })
  })

  function fakeDesktop(): {
    backend: DisplayBackend
    log: string[]
    windows: WindowInfo[]
    state: { text: string }
  } {
    const log: string[] = []
    const state = { text: '[1] Window "Notes"\n  [2] Button "Save" @(100,100)\n' }
    const windows: WindowInfo[] = [
      { handle: 10, pid: 100, process: 'notepad', title: 'Notes', x: 0, y: 0, width: 800, height: 600, minimized: false, foreground: true },
      { handle: 20, pid: 200, process: 'calc', title: 'Calculator', x: 820, y: 0, width: 400, height: 500, minimized: false, foreground: false },
    ]
    const backend: DisplayBackend = {
      list: async () => [{ index: 0, name: 'main', primary: true, x: 0, y: 0, width: 1920, height: 1080 }],
      capture: async () => ({ width: 800, height: 600, scale: 1 }),
      pointer: async (x, y, btn, count) => { log.push(`pointer:${String(x)},${String(y)}:${btn}:${String(count)}`) },
      drag: async () => {},
      scroll: async () => {},
      keys: async (chords) => { log.push(`keys:${chords.map(c => c.names.join('+')).join(' ')}`) },
      type: async (text) => {
        log.push(`type:${text}`)
        state.text += `${text}\n`
      },
      windows: async () => windows.map(w => ({ ...w })),
      window: async (handle, action) => {
        log.push(`window:${String(handle)}:${action}`)
        if (action === 'focus') {
          for (const w of windows) w.foreground = w.handle === handle
        }
      },
      open: async (target) => { log.push(`open:${target}`) },
      readText: async () => state.text,
      pressButton: async () => {},
      holdKeys: async () => {},
      place: async () => {},
      launch: async (app) => {
        log.push(`launch:${app}`)
        return `Started ${app}`
      },
      findElements: async (_handle, query) => {
        if (query.name === 'Save') return '=[2] Button "Save" @(100,100)\n'
        return ''
      },
      elementPoint: async () => ({ x: 100, y: 100 }),
      elementAction: async (_handle, index, action: ElementPatternAction) => {
        log.push(`element:${action}:${String(index)}`)
        state.text += 'Saved\n'
        return `[${String(index)}] Button "Save" (focused)`
      },
      close: () => {},
    }
    return { backend, log, windows, state }
  }

  async function mount(backend: DisplayBackend): Promise<void> {
    await ctx.plugin({
      inject: ['tools'],
      apply: (inner: Context) => {
        registerDisplayTools(inner, backend, undefined, { playbooksDir })
      },
    })
  }

  function call(name: string, args: Record<string, unknown>, sessionId?: string) {
    return executeToolFixture(ctx, {
      name,
      callId: brandString<ToolCallId>('playbook-test'),
      arguments: args,
      signal: new AbortController().signal,
      ...(sessionId === undefined ? {} : { agent: { session: { id: sessionId } } as never }),
    })
  }

  it('saves, lists, runs with substituted parameters in order, and deletes a playbook', async () => {
    const { backend, log } = fakeDesktop()
    await mount(backend)

    const emptyList = await call('desktop_playbook', { action: 'list' })
    expect(emptyList.isError).toBe(false)
    expect(emptyList.content[0]).toEqual({ type: 'text', text: 'No saved desktop playbooks.' })

    const saved = await call('desktop_playbook', {
      action: 'save',
      name: 'note-workflow',
      description: 'Open URL, type text, press shortcut, and save',
      params: ['url', 'win', 'body', 'shortcut', 'btn'],
      steps: [
        { action: 'open', target: '{{url}}' },
        { action: 'type', title: '{{win}}', text: '{{body}}', expect: { text: '{{body}}' } },
        { action: 'keys', title: '{{win}}', keys: '{{shortcut}}' },
        { action: 'element', element_action: 'invoke', title: '{{win}}', name: '{{btn}}', expect: { text: 'Saved' } },
      ],
    })
    expect(saved.isError).toBe(false)
    expect(saved.content[0]).toEqual({
      type: 'text',
      text: 'Saved playbook "note-workflow" (4 steps; params: url, win, body, shortcut, btn).',
    })

    // Verify JSON persisted cleanly on disk.
    const onDisk = JSON.parse(await readFile(join(playbooksDir, 'note-workflow.json'), 'utf8')) as {
      name: string
      description: string
      params: string[]
      steps: SequenceStep[]
    }
    expect(onDisk.name).toBe('note-workflow')
    expect(onDisk.params).toEqual(['url', 'win', 'body', 'shortcut', 'btn'])
    expect(onDisk.steps).toHaveLength(4)

    const listed = await call('desktop_playbook', { action: 'list' })
    expect(listed.isError).toBe(false)
    expect(listed.content[0]).toEqual({
      type: 'text',
      text: '- note-workflow (4 steps; params: url, win, body, shortcut, btn) - Open URL, type text, press shortcut, and save',
    })

    const ran = await call('desktop_playbook', {
      action: 'run',
      name: 'note-workflow',
      values: {
        url: 'https://example.com/report',
        win: 'Notes',
        body: 'Quarterly summary',
        shortcut: 'ctrl+s',
        btn: 'Save',
      },
    })
    expect(ran.isError).toBe(false)
    expect(log).toEqual([
      'open:https://example.com/report',
      'type:Quarterly summary',
      'keys:ctrl+s',
      'element:invoke:2',
    ])
    expect(ran.content[0]?.type === 'text' ? ran.content[0].text : '').toContain('Playbook "note-workflow":')
    expect(ran.content[0]?.type === 'text' ? ran.content[0].text : '').toContain('Verified: Found the text "Quarterly summary"')
    expect(ran.content[0]?.type === 'text' ? ran.content[0].text : '').toContain('Verified: Found the text "Saved"')

    const deleted = await call('desktop_playbook', { action: 'delete', name: 'note-workflow' })
    expect(deleted.isError).toBe(false)
    expect(deleted.content[0]).toEqual({ type: 'text', text: 'Deleted playbook "note-workflow".' })

    const missingAfterDelete = await call('desktop_playbook', { action: 'run', name: 'note-workflow', values: {} })
    expect(missingAfterDelete.isError).toBe(true)
    expect(missingAfterDelete.content[0]?.type === 'text' ? missingAfterDelete.content[0].text : '')
      .toContain('playbook "note-workflow" not found')

    const deleteAgain = await call('desktop_playbook', { action: 'delete', name: 'note-workflow' })
    expect(deleteAgain.isError).toBe(true)
  })

  it('refuses missing and unknown parameters before running any step', async () => {
    const { backend, log } = fakeDesktop()
    await mount(backend)

    await call('desktop_playbook', {
      action: 'save',
      name: 'greet',
      steps: [{ action: 'type', title: 'Notes', text: 'Hello {{user}}' }],
    })

    const missing = await call('desktop_playbook', { action: 'run', name: 'greet', values: {} })
    expect(missing.isError).toBe(true)
    expect(missing.content[0]?.type === 'text' ? missing.content[0].text : '').toContain('missing required parameter: user')
    expect(log).toEqual([])

    const unknown = await call('desktop_playbook', {
      action: 'run',
      name: 'greet',
      values: { user: 'Ada', extra: 'bad' },
    })
    expect(unknown.isError).toBe(true)
    expect(unknown.content[0]?.type === 'text' ? unknown.content[0].text : '').toContain('unknown parameter: extra')
    expect(log).toEqual([])
  })

  it('enforces desktop_open safety and window reservations during playbook execution', async () => {
    const { backend, log } = fakeDesktop()
    await mount(backend)

    await call('desktop_playbook', {
      action: 'save',
      name: 'open-link',
      params: ['target'],
      steps: [{ action: 'open', target: '{{target}}' }],
    })

    // Unsafe script scheme substituted at run time must still be refused by assertSafeOpenTarget.
    const unsafeScheme = await call('desktop_playbook', {
      action: 'run',
      name: 'open-link',
      values: { target: 'javascript:alert(1)' },
    })
    expect(unsafeScheme.isError).toBe(true)
    expect(log).toEqual([])

    // UNC network path substituted at run time must still be refused.
    const unsafeUnc = await call('desktop_playbook', {
      action: 'run',
      name: 'open-link',
      values: { target: '\\\\fileserver\\share\\doc.txt' },
    })
    expect(unsafeUnc.isError).toBe(true)
    expect(log).toEqual([])

    // Reserve Notes for session-a, then run a playbook trying to focus Calculator for session-a.
    const reserved = await call('desktop_window', { action: 'reserve', title: 'Notes' }, 'session-a')
    expect(reserved.isError).toBe(false)

    await call('desktop_playbook', {
      action: 'save',
      name: 'focus-win',
      params: ['win'],
      steps: [{ action: 'focus', title: '{{win}}' }],
    })
    const blocked = await call('desktop_playbook', {
      action: 'run',
      name: 'focus-win',
      values: { win: 'Calculator' },
    }, 'session-a')
    expect(blocked.isError).toBe(true)
    expect(blocked.content[0]?.type === 'text' ? blocked.content[0].text : '').toContain('this task reserved')
    expect(log).toEqual([])
  })

  it('refuses invalid playbook names on save, run, and delete', async () => {
    const { backend } = fakeDesktop()
    await mount(backend)

    const badSave = await call('desktop_playbook', {
      action: 'save',
      name: '../escape',
      steps: [{ action: 'sleep', ms: 50 }],
    })
    expect(badSave.isError).toBe(true)
    expect(badSave.content[0]?.type === 'text' ? badSave.content[0].text : '').toContain('invalid playbook name')

    const badRun = await call('desktop_playbook', { action: 'run', name: 'bad name' })
    expect(badRun.isError).toBe(true)
    expect(badRun.content[0]?.type === 'text' ? badRun.content[0].text : '').toContain('invalid playbook name')

    const badDelete = await call('desktop_playbook', { action: 'delete', name: '' })
    expect(badDelete.isError).toBe(true)
    expect(badDelete.content[0]?.type === 'text' ? badDelete.content[0].text : '').toContain('invalid playbook name')
  })

  it('treats malformed and oversized playbook files as absent with a clear error', async () => {
    const { backend, log } = fakeDesktop()
    await mount(backend)

    await writeFile(join(playbooksDir, 'broken.json'), '{not valid json', 'utf8')
    await writeFile(join(playbooksDir, 'oversized.json'), 'x'.repeat(PLAYBOOK_MAX_BYTES + 10), 'utf8')
    await call('desktop_playbook', {
      action: 'save',
      name: 'healthy',
      description: 'Valid playbook',
      steps: [{ action: 'sleep', ms: 50 }],
    })

    const brokenRun = await call('desktop_playbook', { action: 'run', name: 'broken' })
    expect(brokenRun.isError).toBe(true)
    expect(brokenRun.content[0]?.type === 'text' ? brokenRun.content[0].text : '')
      .toContain('malformed and treated as absent')

    const oversizedRun = await call('desktop_playbook', { action: 'run', name: 'oversized' })
    expect(oversizedRun.isError).toBe(true)
    expect(oversizedRun.content[0]?.type === 'text' ? oversizedRun.content[0].text : '')
      .toContain('exceeds 65536 bytes and is treated as absent')

    const listed = await call('desktop_playbook', { action: 'list' })
    expect(listed.isError).toBe(false)
    const listText = listed.content[0]?.type === 'text' ? listed.content[0].text : ''
    expect(listText).toContain('- healthy (1 step; params: none) - Valid playbook')
    expect(listText).toContain('Malformed playbook files treated as absent: broken, oversized')
    expect(log).toEqual([])
  })
})

describe('fill steps', () => {
  it('take parameters in their fields', () => {
    const steps = validatePlaybookSteps([{ action: 'fill', fields: [{ field: 'Item', value: '{{item}}' }], submit: 'Add' }])
    expect(extractPlaceholders(steps)).toEqual(['item'])
    expect(substitutePlaybookSteps(steps, ['item'], { item: 'Rice' })).toEqual([{ action: 'fill', fields: [{ field: 'Item', value: 'Rice' }], submit: 'Add' }])
  })

  it('are refused when a field has no text', () => {
    expect(() => validatePlaybookSteps([{ action: 'fill', fields: [{ field: 'Item' }] }])).toThrow('fields must be a list')
  })
})
