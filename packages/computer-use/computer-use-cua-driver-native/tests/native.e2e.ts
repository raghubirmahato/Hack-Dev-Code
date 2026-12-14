/** Opt-in native SDK compatibility check without screenshots, input, or permission prompts. */
import PersistedSessionDataService from '@hackdevcode/dsh-session-data-persisted'
import SessionProjectionRegistry from '@hackdevcode/dsh-session-projection'
import { executeToolFixture } from '@hackdevcode/dsh-tool-testkit'

import * as NativeToolRegistry from '@hackdevcode/dsh-tool-registry-native'
import { expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import ComputerUseRegistry from '@hackdevcode/dsh-computer-use'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ToolCallId } from '@hackdevcode/dsh-llm'
import SystemPrompt from '@hackdevcode/dsh-system-prompt'
import ToolRuntime from '@hackdevcode/dsh-tools'
import * as NativeProvider from '../src/index.ts'

it.skipIf(process.env.DSH_COMPUTER_USE_NATIVE_E2E !== '1')(
  'loads the installed native SDK, reads permission status without prompting, and shuts down',
  { retry: 0 },
  async ({ signal }) => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      const provider = ctx.plugin(NativeProvider)
      await provider
      expect(ctx.computerUse.providerName).toBe('cua-driver-native')
      const names = ctx.tools.getAll().map(tool => tool.name)
      expect(names).toContain('cua_driver_native__check_permissions')
      expect(names).toContain('cua_driver_native__get_window_state')
      // Besides the native SDK's own tools, this fork adds the whole-desktop tools and the tool loader.
      expect(names.filter(name => !name.startsWith('cua_driver_native__') && !name.startsWith('desktop_') && name !== 'load_tools')).toEqual([])
      expect(names).toEqual(expect.arrayContaining(['desktop_screenshot', 'desktop_pointer', 'desktop_type', 'desktop_element', 'desktop_ocr']))

      const result = await executeToolFixture(ctx, {
        name: 'cua_driver_native__check_permissions',
        callId: brandString<ToolCallId>('native-live-permissions'),
        arguments: { prompt: false },
        signal,
      })
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('Native permission-status call failed')
      if (result.value === null || typeof result.value !== 'object' || Array.isArray(result.value)) {
        throw new Error('Native permission status did not return an MCP result object')
      }
      expect(Array.isArray(result.value.content)).toBe(true)
      expect(result.content.some(block => block.type === 'text')).toBe(true)
      expect(result.content.some(block => block.type === 'image')).toBe(false)

      await provider.dispose()
      expect(ctx.tools.getAll()).toEqual([])
      expect(ctx.computerUse.providerName).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  },
)
