/** Render Windows packaging inputs and resolved build identity without loading machine configuration. */
import { appendFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function text(value) {
  return value.replace(/[&<>"'|`\r\n\\*_\[\]()!~:]/gu, character => `&#${character.charCodeAt(0)};`)
}

/**
 * Summarize allowlisted workflow inputs separately from resolved checkout and version values.
 * @param {NodeJS.ProcessEnv} environment Workflow inputs and GitHub run identity.
 * @returns {string} Markdown parameter tables; no signature or publication success claim.
 */
export function windowsPackagingSummary(environment) {
  const row = (label, value, fallback = '\u672a\u63d0\u4f9b') => `| ${label} | ${value ? `<code>${text(value)}</code>` : fallback} |`
  return [
    '## Windows \u6253\u5305\u53c2\u6570', '',
    '\u4ee5\u4e0b\u8bb0\u5f55\u8f93\u5165\u53c2\u6570\u4e0e\u5df2\u89e3\u6790\u7ed3\u679c\uff0c\u4e0d\u4ee3\u8868\u6784\u5efa\u3001\u7b7e\u540d\u6216\u53d1\u5e03\u6210\u529f\uff1b\u6267\u884c\u7ed3\u679c\u4ee5\u5404\u6b65\u9aa4\u72b6\u6001\u4e3a\u51c6\u3002', '',
    '### \u8f93\u5165\u53c2\u6570', '', '| \u9879\u76ee | \u9009\u62e9\u503c |', '| --- | --- |',
    row('\u6e90\u7801 ref', environment.PACKAGE_SOURCE_REF),
    row('\u73af\u5883', environment.DSH_PACKAGING_PRESET),
    row('\u5347\u7ea7\u901a\u9053', environment.DSH_DESKTOP_UPDATE_CHANNEL),
    row('\u7248\u672c\u6a21\u5f0f', environment.PACKAGE_INPUT_VERSION_MODE),
    row('\u624b\u52a8\u7248\u672c\u53f7', environment.PACKAGE_BUILD_VERSION, '\u672a\u586b\u5199'),
    row('\u7b7e\u540d\u65b9\u5f0f\uff08\u8bf7\u6c42\uff09', environment.PACKAGE_SIGNING),
    row('\u5b89\u88c5\u5668\u538b\u7f29\u7b49\u7ea7', environment.PACKAGE_WINDOWS_COMPRESSION_LEVEL),
    row('\u6d4b\u8bd5 release ID\uff08\u8f93\u5165\uff09', environment.PACKAGE_TEST_RELEASE_ID, '\u4f7f\u7528\u673a\u5668\u9ed8\u8ba4\u503c\uff08\u672c\u6458\u8981\u4e0d\u8bfb\u53d6\uff09'),
    row('\u7f13\u5b58\u547d\u540d\u7a7a\u95f4', environment.PACKAGE_CACHE_NAMESPACE, '\u5171\u4eab\u7f13\u5b58'), '',
    '### \u6267\u884c\u4fe1\u606f', '', '| \u9879\u76ee | \u5df2\u77e5\u503c |', '| --- | --- |',
    row('\u5e73\u53f0', 'win-x64'),
    row('\u5de5\u4f5c\u6d41 ref', environment.GITHUB_WORKFLOW_REF),
    row('\u5de5\u4f5c\u6d41 SHA', environment.GITHUB_WORKFLOW_SHA),
    row('\u68c0\u51fa\u6e90\u7801 SHA', environment.PACKAGE_SOURCE_SHA, '\u5c1a\u672a\u53d6\u5f97'),
    row('\u89e3\u6790\u540e\u7684\u7248\u672c\u53f7', environment.PACKAGE_VERSION, '\u5c1a\u672a\u89e3\u6790\u6210\u529f'),
    row('Runner', environment.RUNNER_NAME),
    row('\u8fd0\u884c ID', environment.GITHUB_RUN_ID),
    row('\u5c1d\u8bd5\u6b21\u6570', environment.GITHUB_RUN_ATTEMPT), '',
  ].join('\n')
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.GITHUB_STEP_SUMMARY) throw new Error('Windows packaging summary requires GITHUB_STEP_SUMMARY')
  await appendFile(process.env.GITHUB_STEP_SUMMARY, windowsPackagingSummary(process.env))
}
