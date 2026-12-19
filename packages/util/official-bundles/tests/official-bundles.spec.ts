/** Shipped profile templates, and the offline catalogs that do not depend on installed provider packages or registry requests. */

import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_BUNDLES, EXPERIMENTAL_BUNDLES, HIDDEN_BUNDLES, MORE_BUNDLES, OFFICIAL_CONNECTOR_CATALOG,
  OFFICIAL_ON_DEMAND_CATALOG, ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES, PROFILE_TEMPLATES,
} from '../src/index.ts'

describe('Official on-demand catalog', () => {
  it('offers exactly the two native subagent integrations with offline English metadata', () => {
    expect(ON_DEMAND_BUNDLES).toEqual(['@hackdevcode/dsh-subagent-claude-code', '@hackdevcode/dsh-subagent-codex'])
  })

  it.each([
    ['on-demand', ON_DEMAND_BUNDLES, OFFICIAL_ON_DEMAND_CATALOG],
    ['connector', CONNECTOR_BUNDLES, OFFICIAL_CONNECTOR_CATALOG],
  ] as const)('embeds offline localized metadata for each %s bundle in list order', (_list, names, catalog) => {
    expect(catalog.map(entry => entry.packageName)).toEqual(names)
    for (const entry of catalog) {
      expect(entry.meta.icon).toMatch(/^data:image\/svg\+xml;base64,/)
      for (const text of [entry.meta.title, entry.meta.description]) {
        if (typeof text === 'string') throw new Error('Official metadata requires a localized map')
        expect(text.en).toMatch(/\S/)
        expect(Object.keys(text)).toEqual(['en'])
      }
      expect(entry).not.toHaveProperty('version')
    }
  })
})

describe('Optional bundles', () => {
  it.each([
    '@hackdevcode/dsh-office-frame-forwarding-bundle',
    '@hackdevcode/dsh-im-bundle',
  ])('ships %s disabled by default and lists it in More with the Experimental badge', (bundleName) => {
    expect(OPTIONAL_BUNDLES).toContain(bundleName)
    expect(MORE_BUNDLES).toContain(bundleName)
    expect(EXPERIMENTAL_BUNDLES.has(bundleName)).toBe(true)
    expect(HIDDEN_BUNDLES.has(bundleName)).toBe(false)
    for (const template of Object.values(PROFILE_TEMPLATES)) {
      expect(template.bundles).not.toContain(bundleName)
    }
  })
})

describe('Shipped profile templates', () => {
  it('stack each mode bundle on base except the standalone minimal SDK and Computer Use MCP trees, and the preset roster on the SDK app', () => {
    expect(PROFILE_TEMPLATES).toEqual({
      acp: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-acp-app'] },
      web: {
        bundles: [
          '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app',
          '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
          '@hackdevcode/dsh-experimental-tool-worktree',
          '@hackdevcode/dsh-experimental-voice-input-bundle',
          '@hackdevcode/dsh-read-aloud-bundle',
          '@hackdevcode/dsh-experimental-terminal-bundle',
          '@hackdevcode/dsh-client-ui-exec-host',
          '@hackdevcode/dsh-session-auto-resume',
        ],
      },
      headless: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-headless'] },
      sdk: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-sdk-app'] },
      'sdk-preset': { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-sdk-app', '@hackdevcode/dsh-sdk-preset'] },
      'sdk-minimal': { bundles: ['@hackdevcode/dsh-sdk-minimal'] },
      'cua-mcp': { bundles: ['@hackdevcode/dsh-cua-mcp'] },
    })
  })

  it('keep every non-promoted template bundle off the plugin manager page and every template bundle out of the optional list', () => {
    // Promoted default-on Web bundles remain visible in Plugin Manager so the person can configure or toggle them.
    const visibleDefaultOn = new Set([
      '@hackdevcode/dsh-experimental-plugin-market-bundle',
      '@hackdevcode/dsh-experimental-session-search',
      '@hackdevcode/dsh-experimental-voice-input-bundle',
      '@hackdevcode/dsh-read-aloud-bundle',
      '@hackdevcode/dsh-experimental-terminal-bundle',
      '@hackdevcode/dsh-session-auto-resume',
    ])
    for (const name of Object.values(PROFILE_TEMPLATES).flatMap(template => template.bundles)) {
      if (!visibleDefaultOn.has(name)) expect(HIDDEN_BUNDLES.has(name)).toBe(true)
      expect(OPTIONAL_BUNDLES).not.toContain(name)
    }
  })
})
