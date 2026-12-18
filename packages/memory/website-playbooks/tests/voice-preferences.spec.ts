/** Deterministic tests for learned Live voice phrasing preferences and their prompt guidance. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@hackdevcode/cordis'
import MemoryStoreService from '@hackdevcode/dsh-memory-store'
import FeedbackMinerService from '@hackdevcode/dsh-feedback-miner'
import SelfImproveService from '@hackdevcode/dsh-self-improve'
import WebsitePlaybooksService from '../src/index.ts'
import {
  buildVoicePreferenceGuidance,
  detectVoicePreferences,
  MAX_VOICE_PREFERENCE_SAMPLE,
  voicePreferenceConfidence,
} from '../src/voice-preferences.ts'

const tempDirs: string[] = []
const contexts: Context[] = []

async function createHost() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-voice-preferences-'))
  tempDirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemoryStoreService, { dbPath: join(dir, 'memory.sqlite') })
  await ctx.plugin(FeedbackMinerService, { dbPath: join(dir, 'feedback.sqlite'), minErrorClusterSize: 2 })
  await ctx.plugin(SelfImproveService, { repoRoot: dir })
  await ctx.plugin(WebsitePlaybooksService)
  return { ctx }
}

/** Emit a failed Live talk user-correction event carrying one spoken utterance. */
function failedCorrection(ctx: Context, utterance: string): void {
  ctx.emit('live-talk/turn-failed' as never, {
    sessionId: 'voice-session',
    kind: 'failed',
    utterance,
    reason: 'user-correction',
  } as never)
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Live voice preference detection', () => {
  it('detects brevity, detail, reply language, and confirmation requests and ignores ordinary commands', () => {
    expect(detectVoicePreferences('Be brief.')).toEqual([{ key: 'brevity', value: 'concise' }])
    expect(detectVoicePreferences("No, that's wrong, give me more detail.")).toEqual([{ key: 'brevity', value: 'detailed' }])
    expect(detectVoicePreferences('Speak in Nepali from now on.')).toEqual([{ key: 'language', value: 'ne' }])
    expect(detectVoicePreferences('Please reply in Spanish.')).toEqual([{ key: 'language', value: 'es' }])
    expect(detectVoicePreferences('Reply in Nepali please.')).toEqual([{ key: 'language', value: 'ne' }])
    expect(detectVoicePreferences('Ask me before doing that.')).toEqual([{ key: 'confirm-before-action', value: 'always' }])
    expect(detectVoicePreferences('Stop listening.')).toEqual([])
    expect(detectVoicePreferences('Open YouTube and play music.')).toEqual([])
    expect(detectVoicePreferences('   ')).toEqual([])
  })

  it('renders confidence and guidance with honest thresholds and language names', () => {
    expect(voicePreferenceConfidence(1)).toBe(0.5)
    expect(voicePreferenceConfidence(3)).toBe(0.75)
    const guidance = buildVoicePreferenceGuidance([
      { key: 'brevity', value: 'concise', evidenceCount: 2, confidence: 2 / 3, sample: 'be brief', updatedAt: 1 },
      { key: 'language', value: 'ne', evidenceCount: 1, confidence: 0.5, sample: 'speak in nepali', updatedAt: 2 },
      { key: 'confirm-before-action', value: 'always', evidenceCount: 1, confidence: 0.5, sample: 'ask first', updatedAt: 3 },
    ])
    expect(guidance).toContain('Keep spoken replies concise')
    expect(guidance).toContain('Reply in Nepali (ne)')
    expect(guidance).toContain('Confirm with the person before taking actions')
    expect(buildVoicePreferenceGuidance([])).toBeUndefined()
    expect(buildVoicePreferenceGuidance([
      { key: 'language', value: 'xx', evidenceCount: 1, confidence: 0.5, sample: '', updatedAt: 1 },
    ])).toBeUndefined()
  })

  it('detects Hindi, Nepali, and Romanized corrections for language, brevity, and confirmation', () => {
    expect(detectVoicePreferences('\u0939\u093f\u0902\u0926\u0940 \u092e\u0947\u0902 \u091c\u0935\u093e\u092c \u0926\u094b'))
      .toEqual([{ key: 'language', value: 'hi' }])
    expect(detectVoicePreferences('\u0928\u0947\u092a\u093e\u0932\u0940\u092e\u093e \u092c\u094b\u0932\u094d\u0928\u0941\u0939\u094b\u0938\u094d'))
      .toEqual([{ key: 'language', value: 'ne' }])
    expect(detectVoicePreferences('\u091b\u094b\u091f\u093e \u091c\u0935\u093e\u092c \u0926\u094b'))
      .toEqual([{ key: 'brevity', value: 'concise' }])
    expect(detectVoicePreferences('\u0935\u093f\u0938\u094d\u0924\u093e\u0930 \u0938\u0947 \u092c\u0924\u093e\u0913'))
      .toEqual([{ key: 'brevity', value: 'detailed' }])
    expect(detectVoicePreferences('\u091b\u094b\u091f\u0915\u0930\u0940\u092e\u093e \u092d\u0928\u094d\u0928\u0941\u0939\u094b\u0938\u094d'))
      .toEqual([{ key: 'brevity', value: 'concise' }])
    expect(detectVoicePreferences('\u0935\u093f\u0938\u094d\u0924\u0943\u0924 \u0930\u0942\u092a\u092e\u093e \u092c\u0924\u093e\u0909\u0928\u0941\u0939\u094b\u0938\u094d'))
      .toEqual([{ key: 'brevity', value: 'detailed' }])
    expect(detectVoicePreferences('\u092a\u0939\u0932\u0947 \u092a\u0942\u091b\u094b \u092b\u093f\u0930 \u0915\u0930\u094b'))
      .toEqual([{ key: 'confirm-before-action', value: 'always' }])
    expect(detectVoicePreferences('\u0939\u093f\u0902\u0926\u0940 \u092e\u0947\u0902 \u092c\u094b\u0932\u094b \u0914\u0930 \u091b\u094b\u091f\u093e \u091c\u0935\u093e\u092c \u0926\u094b'))
      .toEqual([{ key: 'language', value: 'hi' }, { key: 'brevity', value: 'concise' }])
    expect(detectVoicePreferences('hindi me bolo')).toEqual([{ key: 'language', value: 'hi' }])
    expect(detectVoicePreferences('nepali ma kura gara')).toEqual([{ key: 'language', value: 'ne' }])
    expect(detectVoicePreferences('chhota jawab do')).toEqual([{ key: 'brevity', value: 'concise' }])
    expect(detectVoicePreferences('vistar se batao')).toEqual([{ key: 'brevity', value: 'detailed' }])
    expect(detectVoicePreferences('malai sodhera gara')).toEqual([{ key: 'confirm-before-action', value: 'always' }])
    expect(detectVoicePreferences('\u092f\u0942\u091f\u094d\u092f\u0942\u092c \u0916\u094b\u0932\u094b \u0914\u0930 \u0917\u093e\u0928\u093e \u091a\u0932\u093e\u0913'))
      .toEqual([])
  })
})

describe('Live voice preference persistence and RSI ingestion', () => {
  it('learns from Live talk user corrections, accumulates evidence, and supersedes opposite guidance', async () => {
    const { ctx } = await createHost()
    ctx.emit('live-talk/turn-failed' as never, {
      sessionId: 'voice-session',
      kind: 'failed',
      utterance: 'Be brief.',
      reason: 'tool-error',
    } as never)
    failedCorrection(ctx, 'Be brief.')
    await vi.waitFor(async () => {
      const preferences = await ctx.websitePlaybooks.listVoicePreferences()
      expect(preferences).toHaveLength(1)
      expect(preferences[0]).toMatchObject({
        key: 'brevity', value: 'concise', evidenceCount: 1, confidence: 0.5, sample: 'Be brief.',
      })
      expect(typeof preferences[0]?.updatedAt).toBe('number')
    })

    failedCorrection(ctx, 'Be brief please.')
    await vi.waitFor(async () => {
      const preferences = await ctx.websitePlaybooks.listVoicePreferences()
      expect(preferences[0]).toMatchObject({ key: 'brevity', value: 'concise', evidenceCount: 2, sample: 'Be brief please.' })
      expect(preferences[0]?.confidence).toBeCloseTo(2 / 3)
    })

    failedCorrection(ctx, 'No, more detail.')
    await vi.waitFor(async () => {
      const preferences = await ctx.websitePlaybooks.listVoicePreferences()
      expect(preferences).toHaveLength(1)
      expect(preferences[0]).toMatchObject({ key: 'brevity', value: 'detailed', evidenceCount: 1 })
      expect(await ctx.websitePlaybooks.voiceGuidance()).toContain('Give spoken replies with enough detail')
    })

    const longUtterance = `Speak in Nepali. ${'x'.repeat(500)}`
    failedCorrection(ctx, longUtterance)
    await vi.waitFor(async () => {
      const preferences = await ctx.websitePlaybooks.listVoicePreferences()
      const language = preferences.find(item => item.key === 'language')
      expect(language).toMatchObject({ value: 'ne', evidenceCount: 1 })
      expect(language?.sample).toHaveLength(MAX_VOICE_PREFERENCE_SAMPLE)
      expect(await ctx.websitePlaybooks.voiceGuidance()).toContain('Reply in Nepali (ne)')
    })
  })

  it('lists strongest evidence first and forgets specific or whole-family preferences', async () => {
    const { ctx } = await createHost()
    await ctx.websitePlaybooks.forgetVoicePreference('brevity')
    failedCorrection(ctx, 'Speak in Nepali.')
    failedCorrection(ctx, 'Speak in Nepali.')
    failedCorrection(ctx, 'Be brief.')
    await vi.waitFor(async () => {
      const preferences = await ctx.websitePlaybooks.listVoicePreferences()
      expect(preferences.map(item => item.key)).toEqual(['language', 'brevity'])
    })
    expect(await ctx.websitePlaybooks.forgetVoicePreference('language', 'ne')).toBe(1)
    expect(await ctx.websitePlaybooks.forgetVoicePreference('language', 'ne')).toBe(0)
    expect((await ctx.websitePlaybooks.listVoicePreferences()).map(item => item.key)).toEqual(['brevity'])
    expect(await ctx.websitePlaybooks.forgetVoicePreference('brevity')).toBe(1)
    expect(await ctx.websitePlaybooks.listVoicePreferences()).toEqual([])
    expect(await ctx.websitePlaybooks.voiceGuidance()).toBeUndefined()
  })
})
