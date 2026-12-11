/**
 * Offline Cordis composition test for `@hackdevcode/dsh-experimental-voice-input-bundle`:
 * verifies `cordis.patch.yml` composes `SpeechToText` (`defaultProvider: sensevoice-local`,
 * `autoOrder: [sensevoice-local]`), `SenseVoice`, and `SpeechController` with ZERO DeepSeek
 * account or cloud API key.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import SpeechController from '@hackdevcode/dsh-experimental-api-speech-to-text'
import SpeechToText from '@hackdevcode/dsh-experimental-speech-to-text'
import * as SenseVoice from '@hackdevcode/dsh-experimental-speech-to-text-sensevoice'

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
})

interface PatchEntry {
  id: string
  name: string
  config?: Record<string, unknown>
}

describe('voice-input-bundle offline Cordis composition', () => {
  it('composes SpeechToText + SenseVoice + SpeechController offline with zero cloud accounts', async () => {
    const rawPatch = await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8')
    const sanitized = rawPatch.replace(/!!js\s+[^\r\n]+/gu, '"/tmp/sensevoice-home"')
    const docs = yaml.load(sanitized) as { insert: PatchEntry[] }[]
    const entries = docs[0]?.insert ?? []

    const sttEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-speech-to-text')
    const senseVoiceEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-speech-to-text-sensevoice')
    const apiEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-api-speech-to-text')
    expect(sttEntry?.config?.defaultProvider).toBe('sensevoice-local')
    expect(sttEntry?.config?.autoOrder).toEqual(['sensevoice-local'])
    expect(senseVoiceEntry).toBeDefined()
    expect(apiEntry).toBeDefined()
    expect(entries.some(entry => entry.name.includes('deepseek'))).toBe(false)

    // Compose the actual Host services declared by cordis.patch.yml with zero account/API-key services.
    const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-voice-bundle-'))
    dirs.push(dataRoot)
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('typert' as never, { register: () => () => {} } as never)
    ctx.provide('subprocess' as never, { spawn: () => { throw new Error('unexpected spawn during lazy activation') } } as never)

    const defaultProvider = typeof sttEntry?.config?.defaultProvider === 'string' ? sttEntry.config.defaultProvider : ''
    await ctx.plugin(SpeechToText, {
      defaultProvider,
      autoOrder: (sttEntry?.config?.autoOrder as string[] | undefined) ?? [],
    })
    await ctx.plugin(SenseVoice, { dataRoot })
    await ctx.plugin(SpeechController)

    const catalog = ctx.speechController.catalog()
    expect(catalog.selection).toEqual({
      mode: 'explicit',
      providerId: 'sensevoice-local',
      language: 'auto',
    })
    expect(catalog.providers).toHaveLength(1)
    expect(catalog.providers[0]).toMatchObject({
      id: 'sensevoice-local',
      location: 'host-local',
    })
    // Local provider stays lazy on startup and never reports cloud sign-in-required (`unavailable`).
    expect(catalog.providers[0]?.preparation.phase).not.toBe('unavailable')
  })
})
