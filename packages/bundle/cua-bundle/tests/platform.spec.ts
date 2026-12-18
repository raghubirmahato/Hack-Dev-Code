/** Explicit patch overlays bypass bundle admission and must not import an absent native provider. */
import { readFile } from 'node:fs/promises'
import { Context } from '@hackdevcode/cordis'
import Loader, { interpolate, type EntryOptions } from '@hackdevcode/cordis-plugin-loader'
import { parseEntryYaml } from '@hackdevcode/cordis-plugin-include'
import { expect, it, vi } from 'vitest'

it.each(['darwin', 'win32', 'linux'])('loads the exported patch directly on %s and selects its native provider', async (platform) => {
  const patch = parseEntryYaml(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as { insert: EntryOptions[] }[]
  for (const id of ['cua-macos', 'cua-windows']) {
    expect(patch[0]!.insert.find(row => row.id === id)?.name).toBe(`@hackdevcode/dsh-${id}`)
  }
  expect(patch[0]!.insert.find(row => row.id === 'chrome')?.config).toMatchObject({
    mode: 'site', headless: false, isolated: false, vision: true, screenshotMaxWidth: 1280,
  })
  const ctx = new Context()
  await ctx.plugin(Loader)
  if (!ctx.loader.internal) throw new Error('Loader module importer is unavailable')
  const imported = vi.spyOn(ctx.loader.internal, 'import').mockImplementation(async (name: string) => {
    if (platform !== 'darwin' && name === '@hackdevcode/dsh-cua-macos') {
      throw new Error('native provider is absent from this installation')
    }
    return { name, apply: () => {} }
  })
  try {
    for (const row of patch[0]!.insert) {
      await ctx.loader.create({ ...row, disabled: Boolean(interpolate({ process: { platform } }, row.disabled)) })
    }
    await ctx.loader.await()
    const imports = imported.mock.calls.map(call => call[0])
    expect(imports).toContain('@hackdevcode/dsh-cua')
    expect(imports).toContain('@hackdevcode/dsh-computer-use')
    expect(imports.includes('@hackdevcode/dsh-cua-macos')).toBe(platform === 'darwin')
    // Windows and Linux use the cross-platform driver; the native Windows provider is opt-in.
    expect(imports.includes('@hackdevcode/dsh-computer-use-cua-driver-native')).toBe(platform !== 'darwin')
    expect(imports.includes('@hackdevcode/dsh-cua-windows')).toBe(false)
  } finally {
    await ctx.fiber.dispose()
    imported.mockRestore()
  }
})
