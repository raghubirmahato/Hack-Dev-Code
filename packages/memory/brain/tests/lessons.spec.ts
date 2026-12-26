import { tmpdir } from 'node:os'
import { Context } from '@hackdevcode/cordis'
import { provideWorkingDirectoryFixture } from '@hackdevcode/dsh-agent-loop-testkit'
import LocalFileSystem from '@hackdevcode/dsh-fs-local'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import type { Session } from '@hackdevcode/dsh-session'
import { expect, it, vi } from 'vitest'
import BrainService from '../src/index.ts'

it('finds a lesson that a later task words differently, and nothing for an unrelated one', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  for (const content of [
    'The heating controller restarts if two people change the temperature at the same moment.',
    'Video exports with H.265 do not play on the old television; use H.264.',
    'Send the weekly report on Friday before noon to the whole team.',
  ]) await ctx.memoryStore.storeEpisode({ content, tags: ['lesson'] })
  const first = async (query: string): Promise<string | undefined> =>
    (await ctx.memoryStore.recallEpisodes(query, { limit: 1 }))[0]?.memory.content
  await expect.poll(() => first('thermostat reboots when several users adjust it')).toContain('heating controller')
  expect(await first('when should colleagues receive the summary mail')).toContain('weekly report')
  expect(await first('tune a guitar by ear')).toBeUndefined()
  await ctx.fiber.dispose()
})

it('remembers a lesson by the program both name, however the request is worded', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  await ctx.memoryStore.upsertPlaybook({
    name: 'courier-letter', domain: 'folder:/elsewhere', trigger: 'When a letter goes out from this workspace',
    steps: ['Set COURIER_MODE=signed and run: node courier.js letter.txt --to KT-210 --weight 150'],
  })
  await ctx.memoryStore.upsertPlaybook({ name: 'tests', domain: 'general', trigger: 'When tests start', steps: ['Run the script in package.json'] })
  const session = (cwd: string): Session => ({ header: { cwd } }) as unknown as Session
  const far = await ctx.brain.bringToMind(session('/here'), 'Bring parcel.txt to PK 305 with bin/courier.js; it weighs 330 grams.')
  expect(far).toContain('COURIER_MODE=signed')
  expect(far).toContain('learned in another folder')
  expect(await ctx.brain.bringToMind(session('/elsewhere'), 'courier.js again, please')).not.toContain('another folder')
  // A name every project has says nothing.
  expect(await ctx.brain.bringToMind(session('/here'), 'Look at package.json')).toBe('')
  await ctx.fiber.dispose()
})

it('shows a lesson that holds a long call whole', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  const call = `desktop_sequence ${JSON.stringify({ steps: Array.from({ length: 24 }, (_, i) => ({ action: 'element', element_action: 'click', name: `Control ${String(i)}` })) })}`
  await ctx.memoryStore.upsertPlaybook({ name: 'shop-ledger', domain: 'general', trigger: 'When adding an entry to the Shop ledger window', steps: [call, call] })
  const session = { header: { cwd: '/here' } } as unknown as Session
  const text = await ctx.brain.bringToMind(session, 'Add an entry to the Shop ledger window')
  expect(call.length).toBeGreaterThan(1_500)
  expect(text).toContain(`${call}; ${call}`)
  await ctx.fiber.dispose()
})

it('finds the one lesson that fits among many that share a word, and says that it is from another folder', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  for (let index = 0; index < 30; index++) {
    const id = String(index)
    await ctx.memoryStore.upsertPlaybook({ name: `oven-${id}`, trigger: 'When somebody says please, printed or not', steps: ['Ask first'] })
    await ctx.memoryStore.recordPlaybookOutcome(`oven-${id}`, true)
  }
  await ctx.memoryStore.upsertPlaybook({
    name: 'summer-poster', domain: 'folder:/elsewhere', trigger: 'When the poster of the bakery is due', steps: ['Use tray 2'],
  })
  const session = { header: { cwd: '/here' } } as unknown as Session
  const text = await ctx.brain.bringToMind(session, 'Could you please do this for me: the bakery wants its poster printed')
  expect(text).toContain('Use tray 2')
  expect(text).toContain('learned in another folder')
  expect(text).not.toContain('Ask first')
  await ctx.fiber.dispose()
})

it('brings the lesson that fits first by its telling words, and none for an unrelated request', async () => {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, tmpdir())
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(MemoryStoreService, { dbPath: ':memory:' })
  await ctx.plugin(BrainService, { dbPath: ':memory:' })
  const lessons = {
    'calculator-type-and-read': 'When a calculation (for example 348 times 27) must be done in the Calculator app and the displayed result read.',
    'mousepad-open-save-as-dialog': 'When text must be entered into a new Mousepad document, saved to a specific path through the Save As dialog, and the app closed.',
    'mousepad-find-replace-dialog': "When replacing text in an existing file using Mousepad's Find and Replace dialog.",
    'files-app-create-folder-move-rename': 'When using the Files app GUI to create a new folder in the open directory, move selected files into it, '
      + 'rename one of them, and close the window.',
    'ledger-delete-entry-save-close': 'When deleting an existing entry in the "Shop ledger" window, saving the ledger, and closing the window.',
    'settings-custom-keyboard-shortcut': 'When adding a custom keyboard shortcut in the Settings app GUI (name, command and key combination).',
    'image-viewer-ocr-read-text': 'When a receipt or other image must be opened in the desktop picture viewer and its text read by OCR.',
    'mousepad-close-without-saving': 'When a modified Mousepad document must be closed while discarding the unsaved changes.',
    'settings-clock-show-weekday': 'When the GNOME Settings app must be used via its window to make the top-bar clock show the day of the week, then close Settings.',
    'terminal-run-command-read-output': 'When a shell command must be run inside the desktop Terminal app and its printed output read.',
  }
  for (const [name, trigger] of Object.entries(lessons)) await ctx.memoryStore.upsertPlaybook({ name, trigger, steps: ['Do it'] })
  // The table of meanings is read in the background; what it adds must not change what the words decide.
  await vi.waitFor(async () => { expect((await ctx.memoryStore.listPlaybooks({ query: 'calculator' }))[0]?.nearness).toBeDefined() }, 10_000)
  // What worked often does not push out what fits.
  for (let run = 0; run < 6; run++) await ctx.memoryStore.recordPlaybookOutcome('files-app-create-folder-move-rename', true)
  const recalled = async (request: string): Promise<string[]> => {
    const session = { header: { cwd: '/here' } } as unknown as Session
    return [...(await ctx.brain.bringToMind(session, request)).matchAll(/Playbook "([^"]+)"/gu)].map(([, name = '']) => name)
  }
  for (const [request, name] of [
    ['Open the Calculator app and work out 348 times 27 in it. Then write only the result into a new document in Mousepad and save it as /w/calc.txt '
    + 'through its Save dialog. Close both apps at the end.', 'calculator-type-and-read'],
    ['Open /w/story.txt in Mousepad, replace every "colour" with "color" using its own Find and Replace window, save the file and close the app. '
    + 'Do it in the app, not with a command.', 'mousepad-find-replace-dialog'],
    ['Use the Files app (its window, not a command) to make a folder named "Invoices 2026" inside /w, move march.txt and april.txt into it, and rename '
    + 'april.txt to april-paid.txt. Leave keep.txt where it is. Close the window at the end.', 'files-app-create-folder-move-rename'],
    ['The window "Shop ledger" is open on this desktop. Delete the entry Old printer. Save the ledger and close the window.', 'ledger-delete-entry-save-close'],
    ['Open the Terminal app on this desktop, run "sh /w/count.sh" in its window, and put the result code it prints into /w/code.txt using Mousepad. '
    + 'Close both windows at the end.', 'terminal-run-command-read-output'],
    ['In the Settings app of this desktop (its window, not a command), add a custom keyboard shortcut named "Quick sums" that starts gnome-calculator '
    + 'when Ctrl+Alt+K is pressed. Close Settings at the end.', 'settings-custom-keyboard-shortcut'],
    ['In the Settings app (use its window, not a command), make the clock in the top bar show the day of the week. Close Settings at the end.', 'settings-clock-show-weekday'],
    ['Open /w/receipt.png in the picture viewer of this desktop, read the receipt number and the total from it, and write them into /w/receipt.txt '
    + 'as one line: number, a space, total. Close the picture viewer.', 'image-viewer-ocr-read-text'],
  ] as const) {
    const names = await recalled(request)
    expect(names[0], request).toBe(name)
    expect(names.length).toBeLessThanOrEqual(3)
  }
  expect(await recalled('Open /w/draft.txt in Mousepad and add the line "test only" at the end. Then close the window without saving: the file must stay '
    + 'as it was. Then make a copy of the file named draft-copy.txt in the same folder.')).toContain('mousepad-close-without-saving')
  for (const request of [
    'Write a short poem about the sea and save it in a text file on my desktop please', 'What is the weather in Kathmandu tomorrow, and should I take an umbrella?',
    'Fix the failing test in the login module and explain what the bug was', 'Open the budget spreadsheet, add a new row for rent and close the window',
  ]) expect(await recalled(request), request).toEqual([])
  // The same job asked for without any of the lesson's words.
  await ctx.memoryStore.upsertPlaybook({
    name: 'resize-photos-for-web', trigger: 'When pictures must be made smaller before they go on a website', steps: ['Do it'],
  })
  expect(await recalled('shrink these images so the page loads quicker')).toEqual(['resize-photos-for-web'])
  await ctx.fiber.dispose()
})
