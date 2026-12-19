/**
 * Offline Cordis composition test for `@hackdevcode/dsh-experimental-voice-input-bundle`:
 * verifies `cordis.patch.yml` composes `SpeechToText` (`defaultProvider: auto`,
 * `autoOrder: [whisper-local]`), `Whisper`, optional `SenseVoice`, and
 * `SpeechController` with zero DeepSeek account or cloud API key.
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
import * as Whisper from '@hackdevcode/dsh-speech-to-text-whisper'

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
  it('composes SpeechToText + Whisper + SenseVoice + SpeechController offline with whisper-local first', async () => {
    const rawPatch = await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8')
    const sanitized = rawPatch.replace(/!!js\s+[^\r\n]+/gu, '"/tmp/voice-home"')
    const docs = yaml.load(sanitized) as { insert: PatchEntry[] }[]
    const entries = docs[0]?.insert ?? []

    const sttEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-speech-to-text')
    const whisperEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-speech-to-text-whisper')
    const senseVoiceEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-speech-to-text-sensevoice')
    const apiEntry = entries.find(entry => entry.name === '@hackdevcode/dsh-experimental-api-speech-to-text')
    expect(sttEntry?.config?.defaultProvider).toBe('auto')
    expect(sttEntry?.config?.autoOrder).toEqual(['whisper-local'])
    expect(whisperEntry).toBeDefined()
    // Accuracy defaults: product names are spelled exactly in transcripts, turbo is the main model, mixed Hindi-English
    // speech is never cut short by the Whisper tiny English shortcut, and detection chooses among English, Hindi and Nepali.
    expect(sttEntry?.config?.vocabulary).toEqual(expect.arrayContaining(['Hack Dev Code', 'HackDev']))
    expect(whisperEntry?.config?.model).toBe('turbo')
    expect(whisperEntry?.config?.fastEnglish).toBe(false)
    expect(whisperEntry?.config?.languageCandidates).toEqual(['en', 'hi', 'ne'])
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
    await ctx.plugin(Whisper, { dataRoot: join(dataRoot, 'whisper') })
    await ctx.plugin(SenseVoice, { dataRoot: join(dataRoot, 'sensevoice') })
    await ctx.plugin(SpeechController)

    const catalog = ctx.speechController.catalog()
    expect(catalog.selection).toEqual({
      mode: 'auto',
      providerId: 'whisper-local',
      language: 'auto',
    })
    expect(catalog.providers.map(provider => provider.id)).toEqual(['whisper-local', 'sensevoice-local'])
    expect(catalog.providers[0]).toMatchObject({
      id: 'whisper-local',
      location: 'host-local',
    })
    expect(catalog.providers[0]?.languages).toContain('ne')
    expect(catalog.providers[0]?.languages).toContain('hi')
    expect(catalog.providers[0]?.languages).toContain('en')
    // Local providers stay lazy on startup and never report cloud sign-in-required (`unavailable`).
    expect(catalog.providers.every(provider => provider.preparation.phase !== 'unavailable')).toBe(true)
  })
})
