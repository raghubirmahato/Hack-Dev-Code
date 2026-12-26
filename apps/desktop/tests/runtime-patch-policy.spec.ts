import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { prepareRuntimePatches } from '../scripts/prepare-runtime-patches.ts'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

// Packaging stops at a patch nobody decided about, but only after the whole build; this says so at once.
it('has a decision for every patch of the workspace, and ships the patched browser server', () => {
  const project = mkdtempSync(join(tmpdir(), 'hackdev-patches-'))
  folders.push(project)
  writeFileSync(join(project, 'pnpm-workspace.yaml'), 'packages: []\n')
  const { patches, workspaceOnly } = prepareRuntimePatches(project, repository)
  const server = patches.find(({ name }) => name === 'chrome-devtools-mcp')
  expect(server).toBeDefined()
  expect(readFileSync(join(project, server?.path ?? ''), 'utf8')).toContain('use_saved_sign_in')
  expect(workspaceOnly).not.toContain('chrome-devtools-mcp')
})
