/** Verifies the opt-in IM bundle patch declares Telegram store + Lark and excludes QQ. */
import { readFile } from 'node:fs/promises'
import { parseEntryYaml } from '@hackdevcode/cordis-plugin-include'
import type { EntryOptions } from '@hackdevcode/cordis-plugin-loader'
import { describe, expect, it } from 'vitest'

describe('IM bundle composition', () => {
  it('mounts IM core, connector, Telegram store, and Lark while excluding QQ', async () => {
    const patch = parseEntryYaml(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as {
      insert: EntryOptions[]
    }[]
    const rows = patch[0]?.insert ?? []
    const ids = rows.map(row => row.id)
    const names = rows.map(row => row.name)

    expect(ids).toContain('im-http')
    expect(ids).toContain('im-core')
    expect(ids).toContain('im-markdown')
    expect(ids).toContain('im')
    expect(ids).toContain('im-session-commands')
    expect(ids).toContain('im-connector')
    expect(ids).toContain('im-connector-ui')
    expect(ids).toContain('im-telegram-store')
    expect(ids).toContain('im-connector-lark')

    expect(names).toContain('@hackdevcode/dsh-im-telegram-store')
    expect(names).toContain('@hackdevcode/dsh-im-connector-lark')
    expect(ids.join(' ')).not.toMatch(/qq/i)
    expect(names.join(' ')).not.toMatch(/qq/i)
  })
})
