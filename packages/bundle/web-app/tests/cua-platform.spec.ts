/** Explicit patch overlays bypass bundle admission and must not import an absent native provider. */
import { readFile } from 'node:fs/promises'
import { Context } from '@hackdevcode/cordis'
import Loader, { interpolate, type EntryOptions } from '@hackdevcode/cordis-plugin-loader'
import { parseEntryYaml } from '@hackdevcode/cordis-plugin-include'
import { expect, it, vi } from 'vitest'
import ComputerUseGroup from '../../../computer-use/cua/src/runtime-group.ts'

it.each(['darwin', 'win32', 'linux'])('loads the exported patch directly on %s and selects its native provider', async (platform) => {
  const patch = parseEntryYaml(await readFile(new URL('../cua.patch.yml', import.meta.url), 'utf8')) as { insert: EntryOptions[] }[]
  const rows = patch[0]!.insert.find(entry => entry.id === 'cua-runtime')!.config as EntryOptions[]
  for (const id of ['cua-macos', 'cua-windows']) {
    const row = rows.find(entry => entry.id === id)
    expect(row?.name).toBe(`@hackdevcode/dsh-${id}`)
    expect(row?.config).toEqual({ agentPreset: 'ptc' })
  }
  const ctx = new Context()
  await ctx.plugin(Loader)
  if (!ctx.loader.internal) throw new Error('Loader module importer is unavailable')
  const imported = vi.spyOn(ctx.loader.internal, 'import').mockImplementation(async (name: string) => {
    if (platform !== 'darwin' && name === '@hackdevcode/dsh-cua-macos') {
      throw new Error('native provider is absent from this installation')
    }
    if (name === '@hackdevcode/dsh-cua/runtime-group') return { default: ComputerUseGroup }
    return { name, apply: () => {} }
  })
  try {
    const selected = rows.map(row => ({ ...row, disabled: Boolean(interpolate({ process: { platform } }, row.disabled)) }))
    for (const row of patch[0]!.insert) {
      await ctx.loader.create(row.group ? { ...row, config: selected } : {
        ...row, disabled: Boolean(interpolate({ process: { platform } }, row.disabled)),
      })
    }
    await ctx.loader.await()
    const imports = imported.mock.calls.map(call => call[0])
    expect(imports.includes('@hackdevcode/dsh-computer-use')).toBe(true)
    // Linux mounts the driver directly; on Windows it waits for the Computer use switch.
    expect(imports.includes('@hackdevcode/dsh-computer-use-cua-driver-native')).toBe(platform === 'linux')
    expect(imports.includes('@hackdevcode/dsh-browser-use')).toBe(true)
    expect(imports.includes('@hackdevcode/dsh-browser-use-chrome-devtools-mcp')).toBe(true)
    expect(imports).not.toContain('@hackdevcode/dsh-cua-macos')
    expect(imports).not.toContain('@hackdevcode/dsh-app-cast')
    const disable = platform === 'linux' ? undefined : ctx.provide('cuaEnabled', true)
    await ctx.loader.await()
    const afterEnable = imported.mock.calls.map(call => call[0])
    expect(afterEnable.includes('@hackdevcode/dsh-cua')).toBe(platform !== 'linux')
    expect(afterEnable.includes('@hackdevcode/dsh-cua-macos')).toBe(platform === 'darwin')
    expect(afterEnable.includes('@hackdevcode/dsh-computer-use-cua-driver-native')).toBe(platform !== 'darwin')
    // cua-windows stays opt-in because cua-driver covers Windows; app-cast stays opt-in off by default.
    expect(afterEnable.includes('@hackdevcode/dsh-cua-windows')).toBe(false)
    expect(afterEnable.includes('@hackdevcode/dsh-app-cast')).toBe(false)
    expect(afterEnable.includes('@hackdevcode/dsh-cua-animations')).toBe(platform !== 'linux')
    if (platform === 'darwin') {
      await Promise.resolve(disable?.())
      await ctx.loader.await()
      expect([...ctx.loader.entries()].some(entry => entry.options.id === 'cua-macos')).toBe(false)
    }
    if (platform === 'win32') {
      // Turning Computer use off unmounts the Windows desktop driver with the rest of the group.
      await Promise.resolve(disable?.())
      await ctx.loader.await()
      expect([...ctx.loader.entries()].some(entry => entry.options.id === 'cua-driver')).toBe(false)
    }
  } finally {
    await ctx.fiber.dispose()
    imported.mockRestore()
  }
})
