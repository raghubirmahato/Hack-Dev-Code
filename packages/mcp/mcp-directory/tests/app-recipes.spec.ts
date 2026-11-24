import { describe, expect, it } from 'vitest'
import { desktopApp } from '../src/app-discovery.ts'
import { controlMode } from '../src/app-probe.ts'
import type { AppProfile } from '../src/app-probe.ts'
import { builderPrompt, builderReminder } from '../src/app-builder.ts'
import { MAX_RECIPES, recipeLines, stepTools, validateRecipes } from '../src/app-recipes.ts'

const PROFILE = {
  platform: 'linux', com: [], dbus: ['org.example.App'],
  clis: [{ command: ['/usr/bin/app'], label: 'app', helpFlag: '--help', help: '', commands: [], options: [] }],
} satisfies Pick<AppProfile, 'platform' | 'com' | 'dbus' | 'clis'>

describe('controlMode', () => {
  const app = { key: 'a', name: 'A', kind: 'desktop' as const, launch: ['a'], source: 'test' }
  it('treats a terminal program as command line only, and a window program by what else it offers', () => {
    expect(controlMode({ app: { ...app, terminal: true }, clis: [], com: [], dbus: [] })).toBe('cli')
    expect(controlMode({ app, binary: { path: 'a.exe', bytes: 1, format: 'pe', subsystem: 'console' }, clis: [], com: [], dbus: [] })).toBe('cli')
    expect(controlMode({ app, clis: PROFILE.clis, com: [], dbus: [] })).toBe('hybrid')
    expect(controlMode({ app, clis: [], com: ['Excel.Application'], dbus: [] })).toBe('hybrid')
    expect(controlMode({ app, clis: [], com: [], dbus: [] })).toBe('gui')
  })

  it('marks a desktop entry that runs in a terminal', () => {
    const exists = (file: string) => ['/usr/bin/nmap', '/usr/share/kali-menu/exec-in-shell', '/usr/bin/mousepad'].includes(file)
    const entry = (lines: string[]) => ['[Desktop Entry]', 'Type=Application', ...lines].join('\n')
    expect(desktopApp('nmap.desktop', 'f', entry(['Name=nmap', 'Exec=/usr/share/kali-menu/exec-in-shell "nmap -h"']), '/usr/bin', exists)?.terminal).toBe(true)
    expect(desktopApp('top.desktop', 'f', entry(['Name=nmap', 'Exec=nmap', 'Terminal=true']), '/usr/bin', exists)?.terminal).toBe(true)
    expect(desktopApp('mousepad.desktop', 'f', entry(['Name=Mousepad', 'Exec=mousepad %U']), '/usr/bin', exists)?.terminal).toBeUndefined()
  })
})

describe('validateRecipes', () => {
  it('keeps valid command-line and step recipes in their saved shape', () => {
    const { recipes, errors } = validateRecipes([
      {
        name: 'scan', description: ' Scan a host. ', params: [
          { name: 'host', description: 'Target', type: 'string', required: true },
          { name: 'fast', type: 'boolean', flag: ' -F ' },
          { name: 'ports', type: 'number' },
        ],
        cli: { args: ['{fast}', '-p', '{ports}', '{host}'], cli: 'app', stdin: 'x {host}', timeout_ms: 10 },
      },
      { name: 'open_doc', description: 'Open a document.', steps: [{ tool: 'launch', args: { args: ['{path}'] } }, { tool: 'dbus', args: {} }], params: [{ name: 'path', type: 'string' }] },
    ], 'hybrid', PROFILE)
    expect(errors).toEqual([])
    expect(recipes[0]).toEqual({
      name: 'scan', description: 'Scan a host.', params: [
        { name: 'host', description: 'Target', type: 'string', required: true },
        { name: 'fast', description: '', type: 'boolean', flag: '-F' },
        { name: 'ports', description: '', type: 'number' },
      ],
      cli: { args: ['{fast}', '-p', '{ports}', '{host}'], cli: 'app', stdin: 'x {host}', timeout_ms: 1000 },
    })
    expect(recipes[1]?.steps).toEqual([{ tool: 'launch', args: { args: ['{path}'] } }, { tool: 'dbus', args: {} }])
    expect(recipeLines(recipes, name => name)).toEqual(['- do_scan(host, fast?, ports?): Scan a host.', '- do_open_doc(path?): Open a document.'])
  })

  it('says exactly what is wrong with each recipe', () => {
    expect(validateRecipes('nope', 'cli', PROFILE).errors).toEqual(['recipes must be an array'])
    const { errors } = validateRecipes([
      null,
      { name: 'X', description: '' },
      { name: 'dup', description: 'd', cli: { args: [] } },
      { name: 'dup', description: 'd', params: 'nope', cli: { args: [] } },
      { name: 'both', description: 'd', cli: { args: [] }, steps: [] },
      { name: 'unknown_param', description: 'd', params: [{ name: 'Bad' }, { name: 'on', type: 'boolean' }], cli: { args: ['{missing}'], cli: 'other' } },
      { name: 'bad_args', description: 'd', cli: { args: [1] } },
      { name: 'no_steps', description: 'd', steps: [] },
      { name: 'bad_steps', description: 'd', steps: [{ tool: 'ui_tree', args: { name: '{who}' } }, { nope: 1 }, { tool: 'com', args: {} }] },
    ], 'cli', PROFILE)
    expect(errors).toEqual([
      'recipe 1 is not an object',
      'recipe X: name must be snake_case letters, digits and _ (2 to 41 characters)',
      'recipe X: description is empty',
      'recipe X: give exactly one of cli (an argument template) or steps (server tools to run in order)',
      'recipe dup: the name is used twice',
      'recipe dup: params must be an array',
      'recipe both: give exactly one of cli (an argument template) or steps (server tools to run in order)',
      'recipe unknown_param: every param needs a snake_case name',
      'recipe unknown_param: boolean param on needs the flag it adds',
      'recipe unknown_param: cli other is not one of app',
      'recipe unknown_param: {missing} is not one of its params',
      'recipe bad_args: cli.args must be a list of at most 60 strings',
      'recipe no_steps: steps must hold 1 to 20 tool calls',
      'recipe bad_steps: step tool ui_tree is not available for this app (use cli, dbus)',
      'recipe bad_steps: every step needs a tool',
      'recipe bad_steps: step tool com is not available for this app (use cli, dbus)',
    ])
  })

  it('refuses a command line for a window-only app and too many recipes', () => {
    expect(validateRecipes([{ name: 'run', description: 'd', cli: { args: [] } }], 'gui', PROFILE).errors)
      .toEqual(['recipe run: this app has no command line, so the recipe must use steps'])
    const many = Array.from({ length: MAX_RECIPES + 1 }, (_, index) => ({ name: `op_${String(index)}`, description: 'd', cli: { args: [] } }))
    const result = validateRecipes(many, 'cli', PROFILE)
    expect(result.errors).toEqual([`at most ${String(MAX_RECIPES)} recipes, got ${String(MAX_RECIPES + 1)}`])
    expect(result.recipes).toHaveLength(MAX_RECIPES)
  })

  it('offers the step tools that fit the mode and platform', () => {
    expect(stepTools('cli', PROFILE)).toEqual(['cli', 'dbus'])
    expect(stepTools('gui', { ...PROFILE, dbus: [] })).toEqual(['launch', 'windows', 'ui_tree', 'ui_act', 'keys', 'type', 'screenshot', 'close'])
    expect(stepTools('hybrid', { platform: 'win32', com: ['Word.Application'], dbus: [] })).toContain('com')
  })
})

describe('builderPrompt', () => {
  const profile = {
    format: 1, id: 'app', name: 'App', platform: 'linux', probedAt: '', mode: 'gui',
    app: { key: 'app', name: 'App', kind: 'desktop', launch: ['/usr/bin/app'], source: 'test', version: '2.0' },
    clis: [], fileTypes: [], protocols: [], com: [], dbus: [], dataDirs: [],
    accessibility: { api: 'atspi', ready: true, note: '' }, running: [], checks: [], notes: [],
  } satisfies AppProfile
  const recipes = { format: 1 as const, builtAt: '', appVersion: '1.0', mode: 'gui' as const, summary: 'Covers files.', recipes: [{ name: 'open', description: 'd', params: [], steps: [{ tool: 'launch', args: {} }] }] }

  it('briefs a first build, a fix of reported problems, and a re-check after an app update', () => {
    const build = builderPrompt({ kind: 'build', id: 'app', title: 'App', profile, dir: '/d', sandbox: '/d/sandbox' })
    expect(build).toContain('Build the complete set of tools and the skill for App')
    expect(build).toContain('No recipes are saved yet.')
    expect(build).toContain('Start the app with launch')
    expect(build).toContain('program /usr/bin/app')
    // On Linux the brief steers a window builder away from keys and type, which GNOME Wayland holds for a prompt.
    expect(build).toContain('On Linux prefer ui_act')
    expect(builderPrompt({ kind: 'build', id: 'app', title: 'App', profile: { ...profile, platform: 'win32' }, dir: '/d', sandbox: '/s' }))
      .not.toContain('On Linux prefer ui_act')
    const improve = builderPrompt({
      kind: 'improve', id: 'app', title: 'App', profile: { ...profile, mode: 'cli', app: { ...profile.app, executable: '/usr/bin/app' } }, dir: '/d', sandbox: '/d/sandbox', recipes,
      issues: [{ at: 't', kind: 'error', tool: 'do_open', args: '{"x":1}', error: 'line 1\nline 2', appVersion: '2.0' }, { at: 't2', kind: 'reported', tool: '', args: '{}', error: 'missing export', appVersion: '' }],
    })
    expect(improve).toContain('Saved recipes (1): do_open. Covers files.')
    expect(improve).toContain('1. [error] do_open at t (app 2.0)\n   arguments: {"x":1}\n   line 1\n   line 2')
    expect(improve).toContain('2. [reported] (no tool) at t2\n   missing export')
    expect(improve).toContain('resolve true')
    expect(improve).toContain('Read the help of the program and of every subcommand')
    const update = builderPrompt({ kind: 'update', id: 'app', title: 'App', profile: { ...profile, mode: undefined }, dir: '/d', sandbox: '/d/sandbox', recipes, previousVersion: '1.0' })
    expect(update).toContain('App was updated from version 1.0 to 2.0.')
    expect(update).toContain('Cover the command line first')
    expect(builderPrompt({ kind: 'update', id: 'app', title: 'App', profile: { ...profile, app: { ...profile.app, version: undefined } }, dir: '/d', sandbox: '/s' }))
      .toContain('from version unknown to unknown')
    expect(builderReminder('app')).toContain('app_control with action save, app app')
  })
})
