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

describe('Optional Office bundle', () => {
  it('ships disabled by default and appears in More with the Experimental badge', () => {
    const office = '@hackdevcode/dsh-office-frame-forwarding-bundle'
    expect(OPTIONAL_BUNDLES).toContain(office)
    expect(MORE_BUNDLES).toContain(office)
    expect(EXPERIMENTAL_BUNDLES.has(office)).toBe(true)
    expect(HIDDEN_BUNDLES.has(office)).toBe(false)
    for (const template of Object.values(PROFILE_TEMPLATES)) {
      expect(template.bundles).not.toContain(office)
    }
  })
})

describe('Shipped profile templates', () => {
  it('stack each mode bundle on base except the standalone minimal SDK', () => {
    expect(PROFILE_TEMPLATES).toEqual({
      acp: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-acp-app'] },
      web: {
        bundles: [
          '@hackdevcode/dsh-base', '@hackdevcode/dsh-web-app', '@hackdevcode/dsh-cua-bundle',
          '@hackdevcode/dsh-experimental-plugin-market-bundle', '@hackdevcode/dsh-experimental-session-search',
          '@hackdevcode/dsh-experimental-tool-worktree',
          '@hackdevcode/dsh-experimental-voice-input-bundle',
          '@hackdevcode/dsh-read-aloud-bundle',
          '@hackdevcode/dsh-experimental-terminal-bundle',
        ],
      },
      headless: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-headless'] },
      sdk: { bundles: ['@hackdevcode/dsh-base', '@hackdevcode/dsh-sdk-app'] },
      'sdk-minimal': { bundles: ['@hackdevcode/dsh-sdk-minimal'] },
    })
  })
})
