/** Verifies U3 default-on mounts, opt-in boundaries, and zero default DeepSeek/telemetry contact. */
import { readFile } from 'node:fs/promises'
import { parseEntryYaml } from '@hackdevcode/cordis-plugin-include'
import type { EntryOptions } from '@hackdevcode/cordis-plugin-loader'
import { describe, expect, it } from 'vitest'
import { OPTIONAL_BUNDLES, PROFILE_TEMPLATES } from '../../../util/official-bundles/src/index.ts'

async function readPatchRows(relativePath: string): Promise<EntryOptions[]> {
  const patches = parseEntryYaml(await readFile(new URL(relativePath, import.meta.url), 'utf8')) as {
    insert?: EntryOptions[]
  }[]
  return patches.flatMap(patch => patch.insert ?? [])
}

describe('U3 upstream 0.3.0 feature defaults and telemetry boundaries', () => {
  it('mounts core 0.3.0 features by default across base, web-app, presets, and web profile template', async () => {
    const baseRows = await readPatchRows('../../base/cordis.patch.yml')
    const webRows = await readPatchRows('../cordis.patch.yml')
    const cuaRows = await readPatchRows('../cua.patch.yml')
    const chatPresetRows = await readPatchRows('../presets/chat.patch.yml')
    const execHostRows = await readPatchRows('../../../experimental/client-ui-exec-host/cordis.patch.yml')

    const baseNames = new Set(baseRows.map(row => row.name))
    const webNames = new Set(webRows.map(row => row.name))

    // session-store + session-data-persisted + working-directory-context in base
    expect(baseNames.has('@hackdevcode/dsh-session-store')).toBe(true)
    expect(baseNames.has('@hackdevcode/dsh-session-data-persisted')).toBe(true)
    expect(baseNames.has('@hackdevcode/dsh-working-directory-context')).toBe(true)

    // latest-reminder in chat preset
    const chatPreset = chatPresetRows.find(row => row.id === 'preset-chat')
    const chatPlugins = ((chatPreset?.config as { plugins?: EntryOptions[] } | undefined)?.plugins ?? [])
    expect(chatPlugins.some(plugin => plugin.name === '@hackdevcode/dsh-latest-reminder')).toBe(true)

    // ui-react + device-hub + ui-device-info in web-app
    expect(webNames.has('@hackdevcode/dsh-client-ui-react')).toBe(true)
    expect(webNames.has('@hackdevcode/dsh-device-hub')).toBe(true)
    expect(webNames.has('@hackdevcode/dsh-client-ui-device-info')).toBe(true)

    // The Cua Driver (directly on Linux, under the Computer use switch on Windows), chrome, and cua-animations on by default
    expect(cuaRows.some(row => row.id === 'cua-driver-linux' && row.name === '@hackdevcode/dsh-computer-use-cua-driver-native')).toBe(true)
    expect(cuaRows.some(row => row.id === 'chrome' && row.name === '@hackdevcode/dsh-browser-use-chrome-devtools-mcp')).toBe(true)
    const runtimeRows = (cuaRows.find(row => row.id === 'cua-runtime')?.config ?? []) as EntryOptions[]
    const driverRow = runtimeRows.find(row => row.id === 'cua-driver')
    expect(driverRow?.name).toBe('@hackdevcode/dsh-computer-use-cua-driver-native')
    expect(driverRow?.inject).toEqual(['cuaEnabled'])
    const animationsRow = runtimeRows.find(row => row.id === 'cua-animations')
    expect(animationsRow?.name).toBe('@hackdevcode/dsh-cua-animations')
    expect(animationsRow?.disabled).toBeUndefined()

    // exec-host mounted by default in web profile template
    expect(PROFILE_TEMPLATES.web?.bundles).toContain('@hackdevcode/dsh-client-ui-exec-host')
    expect(execHostRows.map(row => row.name)).toEqual([
      '@hackdevcode/dsh-exec-host',
      '@hackdevcode/dsh-exec-host-ssh-config',
      '@hackdevcode/dsh-exec-host-policy',
      '@hackdevcode/dsh-client-ui-exec-host',
    ])
  })

  it('keeps opt-in features disabled by default and excludes QQ integrations', async () => {
    const webRows = await readPatchRows('../cordis.patch.yml')
    const cuaRows = await readPatchRows('../cua.patch.yml')
    const runtimeRows = (cuaRows.find(row => row.id === 'cua-runtime')?.config ?? []) as EntryOptions[]

    // app-cast disabled by default
    const appCastRow = runtimeRows.find(row => row.id === 'app-cast')
    expect(appCastRow?.name).toBe('@hackdevcode/dsh-app-cast')
    expect(appCastRow?.disabled).toBe(true)

    // remote-approvals disabled by default
    const remoteApprovalsRow = webRows.find(row => row.id === 'remote-approvals')
    expect(remoteApprovalsRow?.name).toBe('@hackdevcode/dsh-remote-approvals')
    expect(remoteApprovalsRow?.disabled).toBe(true)

    // opt-in bundles stay out of all shipped profile templates
    for (const optIn of [
      '@hackdevcode/dsh-im-bundle',
      '@hackdevcode/dsh-experimental-inspector-profile',
    ]) {
      expect(OPTIONAL_BUNDLES).toContain(optIn)
      for (const template of Object.values(PROFILE_TEMPLATES)) {
        expect(template.bundles).not.toContain(optIn)
      }
    }

    // Sessions cut off by a crash or restart resume on their own in the Web profile.
    expect(PROFILE_TEMPLATES.web.bundles).toContain('@hackdevcode/dsh-session-auto-resume')
    expect(OPTIONAL_BUNDLES).not.toContain('@hackdevcode/dsh-session-auto-resume')

    // No QQ package anywhere in templates or optional bundles
    const allBundleNames = [
      ...Object.values(PROFILE_TEMPLATES).flatMap(template => template.bundles),
      ...OPTIONAL_BUNDLES,
    ]
    expect(allBundleNames.join(' ')).not.toMatch(/qq/i)
  })

  it('ensures zero default DeepSeek or telemetry network contact in base and web-app', async () => {
    const baseRows = await readPatchRows('../../base/cordis.patch.yml')
    const webRows = await readPatchRows('../cordis.patch.yml')
    const allRows = [...baseRows, ...webRows]

    // remote-config is never mounted by default
    expect(allRows.some(row => row.name?.includes('remote-config'))).toBe(false)

    // session-log-deepseek is explicitly disabled by default
    const sessionLog = baseRows.find(row => row.id === 'session-log-deepseek')
    expect(sessionLog?.name).toBe('@hackdevcode/dsh-session-log-deepseek')
    expect((sessionLog?.config as { enabled?: boolean } | undefined)?.enabled).toBe(false)

    // desktop-product-telemetry and product-analytics have no default endpoint and stay off outside desktop without OTLP URL
    const hostTelemetry = webRows.find(row => row.id === 'desktop-product-telemetry')
    expect(hostTelemetry?.name).toBe('@hackdevcode/dsh-host-product-telemetry-otel')
    expect(JSON.stringify(hostTelemetry?.config)).toContain('DSH_PRODUCT_ANALYTICS_OTLP_URL')
    const analytics = webRows.find(row => row.id === 'product-analytics')
    expect(analytics?.name).toBe('@hackdevcode/dsh-client-product-analytics')
    expect(JSON.stringify(analytics?.disabled)).toContain('desktop')
  })
})
