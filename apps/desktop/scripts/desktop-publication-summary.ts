/** Render the verified publication plan for GitHub's native deployment reviewers. */
import { load } from 'js-yaml'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { desktopWebsiteInstallerUrl } from '@hackdevcode/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import type { DesktopRetainedSource } from '@hackdevcode/dsh-desktop-publisher/desktop-release-store.ts'
import type { DesktopUploadPlan } from './desktop-upload-plan.ts'

function text(value: string): string {
  return value.replace(/[&<>"'|`\r\n\\*_\[\]()!~:]/gu, character => `&#${character.charCodeAt(0)};`)
}

function code(value: string): string { return `<code>${text(value)}</code>` }
function row(label: string, value: string): string { return `| ${label} | ${value} |` }
function link(url: string, label = url): string { return `<a href="${text(url)}">${text(label)}</a>` }

/**
 * Render Chinese approval details after package, destination and signature verification succeeds.
 * @param source Verified retained packaging identity; a test plan requires its validated release ID.
 * @param plans Validated per-channel upload plans; YAML contents are the bytes that will be uploaded.
 * @param approval Digest bound to the approved manifest and upload plans.
 * File SHA-256 hex supports `shasum -a 256` on downloads; upload reconciliation separately uses SHA-512 base64.
 * @param uploadWebsite Whether the selected operation also replaces the production website installer.
 * @param bucketOverride Bucket name used when website-only publication has no channel upload plan.
 * @returns GitHub-flavored Markdown with final URLs and upload-byte fingerprints, without credentials or local paths.
 */
export async function desktopPublicationSummary(
  source: DesktopRetainedSource,
  plans: readonly { readonly channel: 'nightly' | 'stable'; readonly plan: DesktopUploadPlan }[],
  approval: string,
  uploadWebsite: boolean,
  bucketOverride?: string,
): Promise<string> {
  const first = plans[0]?.plan
  const environmentName = first?.environment ?? source.preset
  const target = first?.target ?? source.target
  const version = first?.version ?? source.version
  const bucket = first?.bucket ?? bucketOverride ?? ''
  const targetChannels = plans.map(entry => entry.channel)
  const files: string[] = []
  const installers: string[] = []
  const feeds: string[] = []
  const percentageRows: string[] = []
  const installerExtension = target === 'win-x64' ? '.exe' : '.dmg'
  for (const { channel, plan } of plans) {
    const origin = new URL(plan.publicUrl).origin
    const url = (key: string) => `${origin}/${key.split('/').map(encodeURIComponent).join('/')}`
    for (const file of plan.artifacts) {
      const hash = createHash('sha256')
      let size = 0
      const bytes = file.contents === undefined ? createReadStream(file.path) : [Buffer.from(file.contents)]
      for await (const chunk of bytes) { size += chunk.length; hash.update(chunk) }
      files.push(row(link(url(file.key), file.filename), `${size} \u5b57\u8282 | ${code(hash.digest('hex'))}`))
      if (!file.channelMetadata && file.filename.endsWith(installerExtension)) installers.push(link(url(file.key)))
      if (file.channelMetadata) {
        feeds.push(link(url(file.key)))
        const metadata = z.object({ stagingPercentage: z.number().optional() }).parse(load(file.contents!))
        const label = plans.length > 1 ? `\u66f4\u65b0\u7070\u5ea6\u6bd4\u4f8b\uff08${channel}\uff09` : '\u66f4\u65b0\u7070\u5ea6\u6bd4\u4f8b'
        percentageRows.push(row(label, metadata.stagingPercentage === undefined ? '\u5168\u91cf\uff08\u672a\u8bbe\u7f6e\uff09' : `${metadata.stagingPercentage}%`))
      }
    }
  }
  const runUrl = `https://github.com/${source.repository}/actions/runs/${source.runId}/attempts/${source.attempt}`
  const environment = environmentName === 'test' ? 'desktop-test' : 'desktop-production'
  const tag = plans.length > 0 && environmentName === 'production'
    ? code(`desktop-v${version}`)
    : environmentName === 'test' ? '\u4e0d\u521b\u5efa\uff08test \u73af\u5883\uff09' : '\u4e0d\u521b\u5efa\uff08\u4ec5\u53d1\u5e03\u5b98\u7f51\u5b89\u88c5\u5305\uff09'
  return [
    '', '## \u53d1\u5e03\u524d\u786e\u8ba4', '',
    `\u6838\u5bf9\u4ee5\u4e0b\u4fe1\u606f\u540e\uff0c\u70b9\u51fb **Review deployments**\uff0c\u9009\u62e9 ${code(environment)} \u5e76\u70b9\u51fb **Approve and deploy**\uff1b\u4fe1\u606f\u6709\u8bef\u8bf7\u70b9\u51fb **Reject**\u3002`, '',
    '| \u9879\u76ee | \u53d1\u5e03\u4fe1\u606f |', '| --- | --- |',
    row('\u53d1\u5e03\u73af\u5883', code(environmentName)),
    row('\u7248\u672c\u53f7', code(version)),
    row('\u5305\u5185\u6e20\u9053\u6807\u8bb0', code(source.channel)),
    row('\u53d1\u5e03\u76ee\u6807\u6e20\u9053', targetChannels.length > 0 ? targetChannels.map(channel => code(channel)).join('\u3001') : '\u4e0d\u53d1\u5e03\u81ea\u52a8\u66f4\u65b0\u6e20\u9053\uff08\u4ec5\u5b98\u7f51\u5b89\u88c5\u5305\uff09'),
    ...percentageRows,
    row('\u5e73\u53f0', code(target)),
    ...(environmentName === 'test' ? [row('\u6d4b\u8bd5 release ID', `${code(source.testReleaseId!)}<br>\u6d4b\u8bd5\u4e0b\u8f7d\u8def\u5f84\u7684\u968f\u673a\u524d\u7f00\uff0c\u7528\u4e8e\u964d\u4f4e\u5730\u5740\u88ab\u731c\u5230\u7684\u53ef\u80fd\u6027\uff1b\u8fde\u7eed\u5347\u7ea7\u6d4b\u8bd5\u9700\u4f7f\u7528\u76f8\u540c\u503c\u3002`)] : []),
    ...(plans.length > 0 ? [
      row('\u4e0b\u8f7d\u5730\u5740\u9884\u89c8', `${installers.join('<br>')}<br>\u53d1\u5e03\u540e\u7684\u76ee\u6807\u5730\u5740\uff0c\u5ba1\u6279\u524d\u4e0d\u4fdd\u8bc1\u53ef\u4e0b\u8f7d\u3002`),
      row('\u5347\u7ea7 YAML', `${feeds.join('<br>')}<br>\u672c\u6b21\u53d1\u5e03\u5c06\u66f4\u65b0\u6b64\u6587\u4ef6\uff1b\u5ba1\u6279\u524d\u53ef\u80fd\u4e0d\u5b58\u5728\u6216\u4ecd\u6307\u5411\u65e7\u7248\u672c\u3002`),
    ] : []),
    row('\u6253\u5305\u6765\u6e90', `${link(runUrl, `\u67e5\u770b\u6253\u5305\u8fd0\u884c #${source.runId} · \u7b2c ${source.attempt} \u6b21\u5c1d\u8bd5`)}<br>\u6e90\u7801\uff1a${code(`${source.sourceRef} @ ${source.commit}`)}<br>\u6253\u5305\u673a\u5668\uff1a${code(source.runnerName)}`),
    row('\u7b7e\u540d\u4e0e\u516c\u8bc1', target === 'win-x64' ? 'EXE \u7b7e\u540d\u6821\u9a8c\u901a\u8fc7' : 'DMG \u6821\u9a8c\u901a\u8fc7<br>ZIP \u5185\u5e94\u7528\u6821\u9a8c\u901a\u8fc7'),
    ...(uploadWebsite && environmentName === 'production' ? [row('\u5b98\u7f51\u56fa\u5b9a\u5b89\u88c5\u5305',
      `${link(desktopWebsiteInstallerUrl(target))}<br>\u66ff\u6362\u4e3a\u7248\u672c ${code(version)}\uff1b\u5df2\u6709\u5b89\u88c5\u5305\u4f1a\u88ab\u66ff\u6362\uff0c\u65e0\u9632\u964d\u7ea7\u4fdd\u62a4\uff1b\u5b98\u7f51\u4e0a\u4f20\u4e0e\u5237\u65b0\u5728\u540e\u7eed job \u4e2d\u6267\u884c\uff0c\u53ef\u80fd\u9700\u53e6\u884c\u5ba1\u6279\u3002`)] : []),
    row('Git tag', tag), '', '### \u6279\u51c6\u540e\u5c06\u6267\u884c', '',
    ...(plans.length > 0 ? [
      '1. \u91cd\u65b0\u6821\u9a8c\u4ea7\u7269\u4e0e\u53d1\u5e03\u76ee\u6807\uff1b\u82e5\u4e0e\u5ba1\u6279\u6458\u8981\u4e0d\u4e00\u81f4\u5219\u505c\u6b62\u3002',
      '2. \u9010\u4e2a\u6240\u9009\u6e20\u9053\u72ec\u7acb\u52a0\u9501\uff0c\u4e0a\u4f20\u7f3a\u5c11\u7684\u6587\u4ef6\u5e76\u8df3\u8fc7\u5185\u5bb9\u4e00\u81f4\u7684\u5df2\u6709\u6587\u4ef6\uff1b\u53d1\u73b0\u5185\u5bb9\u51b2\u7a81\u5219\u505c\u6b62\u3002',
      '3. \u66f4\u65b0\u4e0a\u8ff0\u5347\u7ea7 YAML\uff0c\u5e76\u6309\u5355\u6e20\u9053\u4fdd\u5b58\u72ec\u7acb\u53d1\u5e03\u8bb0\u5f55\u3002',
      ...(environmentName === 'production' ? ['4. \u4e3a\u5b9e\u9645\u6253\u5305\u63d0\u4ea4\u521b\u5efa\u4e0a\u8ff0 Git tag\uff1b\u82e5 tag \u521b\u5efa\u5931\u8d25\uff0c\u8bb0\u5f55“\u5df2\u53d1\u5e03\uff0c\u5f85\u8865 tag”\u3002'] : []),
    ] : [
      '1. \u8df3\u8fc7\u81ea\u52a8\u66f4\u65b0\u6e20\u9053\u53d1\u5e03\uff0c\u7531\u540e\u7eed\u5b98\u7f51 job \u6821\u9a8c\u751f\u4ea7\u5b89\u88c5\u5305 SHA-512 \u540e\u66ff\u6362\u5b98\u7f51\u56fa\u5b9a\u4e0b\u8f7d\u5305\u5e76\u5237\u65b0\u7f13\u5b58\u3002',
    ]), '',
    ...(environmentName === 'test' ? ['**\u672c\u6b21\u53ea\u53d1\u5e03 test\uff0c\u4e0d\u4fee\u6539 production\u3002**', ''] : []),
    '<details>', '<summary>\u6280\u672f\u8be6\u60c5\u4e0e\u6587\u4ef6\u6e05\u5355</summary>', '',
    `COS \u5b58\u50a8\u6876\uff1a${code(bucket)}`, '',
    ...(environmentName === 'test' ? [
      'release ID \u53d6\u81ea\u539f\u6253\u5305\u4ea7\u7269\u6e05\u5355\u3002\u6253\u5305\u65f6\u4f18\u5148\u4f7f\u7528\u8868\u5355 `test_release_id`\uff1b\u7559\u7a7a\u5219\u4f7f\u7528\u673a\u5668 `presets/test.env` \u4e2d\u7684 `DOWNLOAD_TEST_RELEASE_ID`\u3002\u53d1\u5e03\u65f6\u4e0d\u91cd\u65b0\u9009\u62e9\u3002', '',
    ] : []),
    `\u5ba1\u6279\u6458\u8981 SHA-256\uff1a${code(approval)}`, '',
    ...(files.length > 0 ? [
      `\u5171 ${files.length} \u4e2a\u6587\u4ef6\uff1b\u5927\u5c0f\u53ca SHA-256 \u5bf9\u5e94\u5b9e\u9645\u4e0a\u4f20\u5b57\u8282\uff0c\u5305\u62ec\u66f4\u65b0\u540e\u7684 YAML \u5185\u5bb9\u3002`, '',
      '| \u6587\u4ef6 | \u5927\u5c0f | SHA-256 |', '| --- | --- | --- |', ...files, '',
    ] : ['\u672c\u6b21\u672a\u52fe\u9009\u81ea\u52a8\u66f4\u65b0\u6e20\u9053\uff0c\u65e0\u6e20\u9053\u6587\u4ef6\u4e0a\u4f20\u6e05\u5355\u3002', '']),
    '</details>', '',
    '\u82e5\u4ed3\u5e93\u4e3a\u516c\u5f00\u4ed3\u5e93\uff0c\u6b64\u6458\u8981\u4e2d\u7684\u4e0b\u8f7d\u8def\u5f84\u53ca test \u53d1\u5e03\u7684 release ID \u4e5f\u4f1a\u516c\u5f00\u3002\u968f\u673a\u524d\u7f00\u4e0d\u80fd\u66ff\u4ee3\u8bbf\u95ee\u9274\u6743\u3002', '',
  ].join('\n')
}
