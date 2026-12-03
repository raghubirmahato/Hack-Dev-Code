/** Actions entrypoint for promoting an already published Desktop package without full package verification. */
import { createHash } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { readDesktopPublishConfig, readDesktopUploadCredentials, requireDesktopEdgeOneZoneId } from './desktop-publish-config.ts'
import { desktopReleasesRoot } from './desktop-releases-root.ts'
import { readRetainedDesktopManifest, retainedDesktopPath } from './desktop-release-store.ts'
import { resolveRetainedDesktopPublication, retainedDesktopPublishApi } from './resolve-retained-desktop-publish-ci.ts'
import { createDesktopPublicationRecord, findDesktopPublication, withDesktopChannelLock } from './desktop-publish-record.ts'
import { prepareDesktopRollout, rolloutDesktopRelease } from './desktop-rollout.ts'
import { desktopPublishCos } from './desktop-publish-cos.ts'
import { publishWebsiteCi, websiteApproval } from './publish-website-ci.ts'
import { desktopPublicationFailure } from './desktop-publication-failure.ts'
import { desktopWebsiteInstallerUrl } from './desktop-auto-update-environment.mjs'

const routeSchema = z.object({
  runId: z.string().regex(/^[1-9]\d*$/u), attempt: z.string().regex(/^[1-9]\d*$/u),
  commit: z.string().regex(/^[a-f0-9]{40}$/u), sourceRef: z.string(), runnerName: z.string(), runnerLabel: z.string(),
  target: z.enum(['mac-arm64', 'mac-x64', 'win-x64']), channel: z.enum(['nightly', 'stable']),
  preset: z.enum(['test', 'production']),
})

function booleanEnv(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name]
  if (value === undefined || value === 'false') return false
  if (value === 'true') return true
  throw new Error(`desktop rollout: ${name} must be "true" or "false"`)
}

function selectedRolloutChannels(
  env: NodeJS.ProcessEnv,
  target: number | undefined,
  website: boolean,
): readonly ('nightly' | 'stable')[] {
  const channels = [
    ...(booleanEnv(env, 'DESKTOP_ROLLOUT_STABLE') ? ['stable' as const] : []),
    ...(booleanEnv(env, 'DESKTOP_ROLLOUT_NIGHTLY') ? ['nightly' as const] : []),
  ]
  if (channels.length === 0 && !website) {
    throw new Error('desktop rollout: select rollout_stable, rollout_nightly, or upload_website')
  }
  if (channels.length > 0 && target === undefined) {
    throw new Error('desktop rollout: percentage is required when rollout channels are selected')
  }
  if (channels.length === 0 && target !== undefined) {
    throw new Error('desktop rollout: select rollout_stable or rollout_nightly when specifying a percentage')
  }
  return channels
}

/**
 * Prepare approval using only identity, initial publication evidence (when channels are selected) and retained metadata.
 * @param env Original machine settings, resolved route and manual rollout inputs.
 * @returns Metadata-only plans and approval digest; no upload credentials are read.
 */
export async function prepareDesktopRolloutCi(env: NodeJS.ProcessEnv) {
  const route = routeSchema.parse(JSON.parse(env.DESKTOP_PUBLISH_ROUTE || '{}'))
  if (route.runnerName !== env.RUNNER_NAME) throw new Error('desktop rollout: original machine required')
  const input = env.DESKTOP_ROLLOUT_PERCENTAGE?.trim() || ''
  if (input !== '' && (!/^\d+$/u.test(input) || Number(input) > 100)) {
    throw new Error('desktop rollout: percentage must be an integer from 0 to 100')
  }
  const target = input === '' ? undefined : Number(input)
  const website = booleanEnv(env, 'DESKTOP_UPLOAD_WEBSITE')
  const channels = selectedRolloutChannels(env, target, website)
  if (website && route.preset !== 'production') {
    throw new Error('desktop rollout: website publication requires production')
  }
  const root = desktopReleasesRoot(env)
  const manifest = await readRetainedDesktopManifest(root, route.runId, route.attempt)
  const source = manifest.source
  for (const field of ['runId', 'attempt', 'commit', 'sourceRef', 'runnerName', 'target', 'channel', 'preset'] as const) {
    if (source[field] !== route[field]) throw new Error('desktop rollout: route differs from retained package')
  }
  if (source.repository !== env.GITHUB_REPOSITORY
    || source.qualification !== (source.target === 'win-x64' ? 'signed' : 'notarized')) {
    throw new Error('desktop rollout: repository or release qualification mismatch')
  }
  const config = await readDesktopPublishConfig(z.string().parse(env.DSH_PACKAGING_CONFIG_DIR), source.preset)
  const zoneId = website ? requireDesktopEdgeOneZoneId(config) : undefined
  if (website) {
    const installerFilename = `hack-dev-code-${source.version}-${source.target}.${source.target === 'win-x64' ? 'exe' : 'dmg'}`
    if (!manifest.files.some(file => file.name === installerFilename)) {
      throw new Error('desktop rollout: selected installer is absent from build manifest')
    }
  }
  const environment = source.preset === 'test'
    ? { DSH_DESKTOP_AUTO_UPDATE_ENV: 'test', DOWNLOAD_TEST_ORIGIN: config.origin,
      DOWNLOAD_TEST_RELEASE_ID: source.testReleaseId ?? '', DOWNLOAD_TEST_COS_BUCKET: config.bucket }
    : { DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DOWNLOAD_PROD_COS_BUCKET: config.bucket }
  const recordsRoot = join(dirname(root), 'upload-records')
  const plans = []
  for (const channel of channels) {
    const plan = await prepareDesktopRollout(retainedDesktopPath(root, route.runId, route.attempt), manifest, environment, channel)
    const destination = `${config.bucket}/${plan.upload.publicUrl}${channel}`
    if (!await findDesktopPublication(recordsRoot, { repository: source.repository,
      runId: route.runId, attempt: route.attempt, destination })) {
      throw new Error(`desktop rollout: initial COS feed publication is not confirmed for channel ${channel}`)
    }
    plans.push({ channel, plan, destination })
  }
  const approval = createHash('sha256').update(JSON.stringify({ manifest, plans, target, website,
    zoneId })).digest('hex')
  return {
    route, root, recordsRoot, config, manifest,
    channels, plans, plan: plans[0]?.plan, destination: plans[0]?.destination,
    target, website, approval,
  }
}

/**
 * Dispatch a lightweight check, rollout, website upload or website cache recovery.
 * @param mode Explicit operation from the trusted workflow.
 * @param env Actions environment with approved original package identity.
 * @returns Resolves after the selected operation and its durable audit complete.
 */
export async function publishDesktopRolloutCi(mode: 'check' | 'apply' | 'website-upload' | 'website-purge',
  env: NodeJS.ProcessEnv): Promise<void> {
  if (mode === 'website-purge') {
    if (env.DESKTOP_UPLOAD_WEBSITE !== 'true') throw new Error('desktop rollout: website publication was not selected')
    // The existing website approval and uploaded journal authorize cache recovery without retained feed files.
    await publishWebsiteCi('purge', env)
    return
  }
  const context = await prepareDesktopRolloutCi(env)
  const { route, root, recordsRoot, config, manifest, channels, plans, target, website, approval } = context
  const rolloutRequested = plans.length > 0
  if (mode === 'check') {
    const channelLabel = channels.length > 0 ? channels.join('+') : 'website'
    const websiteDest = createHash('sha256').update(`${config.bucket}/${route.target}`).digest('hex')
    const label = `${manifest.source.version} / ${channelLabel} / ${route.target} → ${rolloutRequested ? `${target}%` : 'website only'}`
    if (env.GITHUB_OUTPUT) {
      await appendFile(env.GITHUB_OUTPUT, [
        `rollout-requested=${rolloutRequested}`,
        `approval=${approval}`,
        `website-approval=${websiteApproval(manifest, config.bucket)}`,
        `website-destination=${websiteDest}`,
        `label=${label}`,
        '',
      ].join('\n'))
    }
    if (env.GITHUB_STEP_SUMMARY && !env.DESKTOP_ROLLOUT_APPROVAL) {
      const targetLine = rolloutRequested
        ? `${target}%\uff08\u6267\u884c\u65f6\u4ece COS \u6838\u5bf9\u5f53\u524d\u6bd4\u4f8b\uff0c\u4e0d\u5141\u8bb8\u964d\u4f4e\u6bd4\u4f8b\uff09`
        : '\u4e0d\u9002\u7528\uff08\u4ec5\u53d1\u5e03\u5b98\u7f51\u5b89\u88c5\u5305\uff09'
      const websiteNote = website
        ? '\u5b98\u7f51\u5b89\u88c5\u5305\u9762\u5411\u6240\u6709\u4e0b\u8f7d\u7528\u6237\uff0c\u4e0d\u53d7\u81ea\u52a8\u66f4\u65b0\u653e\u91cf\u6bd4\u4f8b\u9650\u5236\uff0c\u4e5f\u4e0d\u8981\u6c42\u5148\u884c\u53d1\u5e03\u81ea\u52a8\u66f4\u65b0\u6e20\u9053\u6216\u653e\u91cf\u8fbe\u5230 100%\u3002\u56fa\u5b9a\u4e0b\u8f7d\u5730\u5740\u65e0\u9632\u964d\u7ea7\u4fdd\u62a4\uff0c\u53d1\u5e03\u8f83\u65e9\u7248\u672c\u4f1a\u66ff\u6362\u8f83\u65b0\u5b89\u88c5\u5305\u3002'
        : ''
      const checkLine = rolloutRequested
        ? '\u5df2\u6309\u6240\u9009\u6e20\u9053\u786e\u8ba4\u9996\u6b21 COS \u53d1\u5e03\u8bb0\u5f55\uff1b\u4e0d\u91cd\u65b0\u8ba1\u7b97\u5168\u90e8\u5b89\u88c5\u5305\u54c8\u5e0c\u6216\u6821\u9a8c\u7b7e\u540d\u3002'
        : '\u4ec5\u5b98\u7f51\u53d1\u5e03\u8df3\u8fc7\u6e20\u9053\u9996\u6b21\u53d1\u5e03\u8bb0\u5f55\u6821\u9a8c\uff1b\u6267\u884c\u4e0a\u4f20\u65f6\u6821\u9a8c\u751f\u4ea7\u5b89\u88c5\u5305\u5927\u5c0f\u4e0e SHA-512\u3002'
      await appendFile(env.GITHUB_STEP_SUMMARY, [
        '## \u684c\u9762\u653e\u91cf\u4e0e\u5b98\u7f51\u53d1\u5e03\u786e\u8ba4',
        '',
        `\u6253\u5305\u8fd0\u884c\uff1a${route.runId} / \u7b2c ${route.attempt} \u6b21\uff1b\u7248\u672c\uff1a${manifest.source.version}\uff1b\u5e73\u53f0\uff1a${route.target}\uff1b\u73af\u5883\uff1a${route.preset}\uff1b`
          + `\u5305\u5185\u6e20\u9053\u6807\u8bb0\uff1a${manifest.source.channel}\uff1b\u653e\u91cf\u76ee\u6807\u6e20\u9053\uff1a${rolloutRequested ? channels.join('\u3001') : '\u4e0d\u8c03\u6574\u6e20\u9053\uff08\u4ec5\u53d1\u5e03\u5b98\u7f51\uff09'}\u3002`,
        '',
        `\u76ee\u6807\u653e\u91cf\u6bd4\u4f8b\uff1a${targetLine}\u3002`,
        '',
        `\u5b98\u7f51\uff1a${website ? `${desktopWebsiteInstallerUrl(route.target)}\uff08\u4e0a\u4f20\u5b89\u88c5\u5305\u5e76\u5237\u65b0\u7f13\u5b58\uff09` : '\u4e0d\u53d8'}\u3002${websiteNote}`,
        '',
        checkLine,
        '',
      ].join('\n'))
    }
    return
  }
  if (env.DESKTOP_ROLLOUT_APPROVAL !== approval) throw new Error('desktop rollout: approved inputs or retained metadata changed')
  if (mode.startsWith('website-') && !website) throw new Error('desktop rollout: website publication was not selected')
  if (mode === 'website-upload') {
    await publishWebsiteCi('upload', env)
    return
  }
  if (plans.length === 0) throw new Error('desktop rollout: no rollout channel was selected')
  const credentials = await readDesktopUploadCredentials(config)
  const directories: string[] = []
  for (const { channel, plan, destination } of plans) {
    await withDesktopChannelLock(join(dirname(root), 'publish-locks'), destination, async () => {
      const journal = await createDesktopPublicationRecord(recordsRoot, {
        repository: manifest.source.repository, runId: route.runId, attempt: route.attempt,
        actor: env.GITHUB_TRIGGERING_ACTOR || env.GITHUB_ACTOR || 'unknown', destination,
        operation: 'rollout', reason: `${mode} (${channel})`, stagingPercentage: target,
      })
      directories.push(journal.directory)
      if (env.GITHUB_OUTPUT) {
        await appendFile(env.GITHUB_OUTPUT,
          `record=${journal.directory}\nrecords<<EOF\n${directories.map(dir => `${dir}/`).join('\n')}\nEOF\n`)
      }
      try {
        const result = await rolloutDesktopRelease(plan, target,
          { transport: desktopPublishCos(plan.upload, credentials), record: event => journal.record(event) })
        await journal.record({ type: 'complete' })
        await journal.finish('complete')
        const summary = `Desktop rollout: ${manifest.source.version} / ${channel} / ${route.target}: ${result.before}% → ${result.after}%\n`
        process.stdout.write(summary)
        if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary)
      } catch (error) {
        await journal.record({ type: 'failed', failure: desktopPublicationFailure(error, 'desktop rollout') })
        await journal.finish('failed')
        throw error
      }
    })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const mode = process.argv[2]
    if (mode === 'route' && process.argv.length === 3) {
      if (!process.env.GITHUB_OUTPUT) throw new Error('desktop rollout: Actions output required')
      const route = await resolveRetainedDesktopPublication(
        process.env, retainedDesktopPublishApi(process.env), readRetainedDesktopManifest)
      await appendFile(process.env.GITHUB_OUTPUT, `route=${JSON.stringify(route)}\npreset=${route.preset}\n`)
    } else {
      const parsed = z.enum(['check', 'apply', 'website-upload', 'website-purge']).parse(mode)
      if (process.argv.length !== 3) throw new Error('desktop rollout: expected one operation')
      await publishDesktopRolloutCi(parsed, process.env)
    }
  } catch (error) {
    process.stderr.write(`${JSON.stringify(desktopPublicationFailure(error, 'desktop rollout'))}\n`)
    process.exitCode = 1
  }
}
