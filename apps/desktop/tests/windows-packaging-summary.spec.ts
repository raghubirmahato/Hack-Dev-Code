/** Workflow summaries distinguish requested options from completed build evidence. */
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { windowsPackagingSummary } from '../scripts/windows-packaging-summary.mjs'

it('separates workflow identity, requested source, and resolved build version', () => {
  const summary = windowsPackagingSummary({
    PACKAGE_SOURCE_REF: 'feature/windows', PACKAGE_SOURCE_SHA: 'source-sha',
    GITHUB_WORKFLOW_REF: 'repo/.github/workflows/windows-package.yml@refs/heads/master',
    GITHUB_WORKFLOW_SHA: 'workflow-sha', PACKAGE_INPUT_VERSION_MODE: 'default',
    PACKAGE_VERSION: '0.2.2-rc.1.20261110.1.1', PACKAGE_SIGNING: 'signed',
    DSH_PACKAGING_PRESET: 'test', DSH_DESKTOP_UPDATE_CHANNEL: 'nightly',
  })
  expect(summary).toContain('| \u6e90\u7801 ref | <code>feature/windows</code> |')
  expect(summary).toContain('| \u68c0\u51fa\u6e90\u7801 SHA | <code>source-sha</code> |')
  expect(summary).toContain('| \u5de5\u4f5c\u6d41 SHA | <code>workflow-sha</code> |')
  expect(summary).toContain('| \u7248\u672c\u6a21\u5f0f | <code>default</code> |')
  expect(summary).toContain('| \u89e3\u6790\u540e\u7684\u7248\u672c\u53f7 | <code>0.2.2-rc.1.20261110.1.1</code> |')
  expect(summary).toContain('\u4e0d\u4ee3\u8868\u6784\u5efa\u3001\u7b7e\u540d\u6216\u53d1\u5e03\u6210\u529f')
})

it('retains unresolved and machine-default labels after an earlier failure', () => {
  const summary = windowsPackagingSummary({ PACKAGE_SOURCE_REF: 'bad-source' })
  expect(summary).toContain('| \u68c0\u51fa\u6e90\u7801 SHA | \u5c1a\u672a\u53d6\u5f97 |')
  expect(summary).toContain('| \u89e3\u6790\u540e\u7684\u7248\u672c\u53f7 | \u5c1aUnknown\u6210\u529f |')
  expect(summary).toContain('\u4f7f\u7528\u673a\u5668Default\u503c\uff08\u672c\u6458\u8981\u4e0dRead\uff09')
  expect(summary).toContain('| \u7f13\u5b58\u547d\u540d\u7a7a\u95f4 | \u5171\u4eab\u7f13\u5b58 |')
})

it('escapes input markup and excludes unrelated environment and private configuration', () => {
  const summary = windowsPackagingSummary({
    PACKAGE_SOURCE_REF: '<script>|\n[link](url)`',
    DSH_DESKTOP_WINDOWS_TOKEN_PIN: 'private-pin-sentinel',
    DSH_PACKAGING_CONFIG_DIR: 'private-directory-sentinel',
  })
  expect(summary).toContain('&#60;script&#62;&#124;&#10;&#91;link&#93;&#40;url&#41;&#96;')
  expect(summary).not.toContain('<script>')
  expect(summary).not.toContain('sentinel')
})

it('appends a summary using the standalone workflow helper without project dependencies', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'windows-summary-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const output = join(root, 'summary.md')
  const helper = join(root, 'windows-packaging-summary.mjs')
  await copyFile(join(import.meta.dirname, '../scripts/windows-packaging-summary.mjs'), helper)
  await writeFile(output, 'Previous summary\n')
  await promisify(execFile)(process.execPath, [helper], {
    env: { GITHUB_STEP_SUMMARY: output, PACKAGE_SOURCE_REF: 'test-ref', PACKAGE_SIGNING: 'unsigned' },
    timeout: 20_000,
  })
  expect(await readFile(output, 'utf8')).toMatch(/^Previous summary\n/u)
  expect(await readFile(output, 'utf8')).toContain('| \u7b7e\u540d\u65b9\u5f0f\uff08\u8bf7\u6c42\uff09 | <code>unsigned</code> |')
})
