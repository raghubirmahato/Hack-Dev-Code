/** Resolve endpoint URL and API key for an existing Settings -> Models provider without copying secrets. */
import type { Context } from '@hackdevcode/cordis'
import {
  credentialKey,
  credentialRef,
  credentialRefConfigured,
  isCredentialKeySegment,
  isCredentialRefName,
  normalizeApiKey,
  resolveCredentialRef,
  splitCredentialEntries,
} from '@hackdevcode/dsh-credentials'
import type {} from '@hackdevcode/dsh-llm'
import type {} from '@hackdevcode/dsh-settings'
import { SpeechTranscriptionError } from '@hackdevcode/dsh-experimental-speech-to-text'
import type { Config } from './config.ts'

/** Well-known OpenAI-compatible provider defaults when the LLM directory omits a fixed endpoint or env ref. */
interface BuiltinProviderDefaults {
  readonly baseURL: string
  readonly apiKeyEnv: string
}

const BUILTIN_DEFAULTS: Readonly<Record<string, BuiltinProviderDefaults>> = {
  openai: { baseURL: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' },
  groq: { baseURL: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY' },
  fireworks: { baseURL: 'https://audio-prod.us-virginia-1.direct.fireworks.ai/v1', apiKeyEnv: 'FIREWORKS_API_KEY' },
  mistral: { baseURL: 'https://api.mistral.ai/v1', apiKeyEnv: 'MISTRAL_API_KEY' },
}

/** Resolved cloud connection target (base URL and transcription endpoint). */
export interface ResolvedCloudTarget {
  readonly llmProvider: string
  readonly model: string
  readonly endpoint: string
  readonly apiKey: string
}

interface ProviderLookup {
  readonly llmProvider: string
  readonly model: string
  readonly baseURL: string | undefined
  readonly refCandidates: readonly string[]
  readonly recordKey: { readonly scope: string; readonly id: string } | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNestedPath(root: unknown, path: readonly string[]): Record<string, unknown> | undefined {
  let cursor: unknown = root
  for (const segment of path) {
    if (!isPlainRecord(cursor)) return undefined
    cursor = cursor[segment]
  }
  return isPlainRecord(cursor) ? cursor : undefined
}

/**
 * Append `/audio/transcriptions` to an OpenAI-compatible base URL cleanly.
 * @param baseURL - provider base URL (e.g. `https://api.openai.com/v1` or `https://api.groq.com/openai/v1`).
 * @returns normalized `/audio/transcriptions` endpoint URL.
 */
export function buildTranscriptionsEndpoint(baseURL: string): string {
  const parsed = new URL(baseURL.trim())
  const trimmedPath = parsed.pathname.replace(/\/+$/u, '')
  if (trimmedPath.endsWith('/audio/transcriptions')) return parsed.toString()
  parsed.pathname = `${trimmedPath}/audio/transcriptions`
  return parsed.toString()
}

function inspectProviderLookup(ctx: Context, config: Config): ProviderLookup {
  const llmProvider = config.llmProvider.get().trim()
  const model = config.model.get().trim()
  const explicitBaseURL = config.baseURL.get()?.trim()
  const explicitEnv = config.apiKeyEnv.get()?.trim()
  const builtin = BUILTIN_DEFAULTS[llmProvider]

  const llm = ctx.get('llm')
  const directoryEntry = llm?.listConfigurableProviders().find(entry => entry.provider === llmProvider)

  let profileBaseURL: string | undefined
  let profileApiKeyEnv: string | undefined
  const settings = ctx.get('settings')
  if (directoryEntry !== undefined && settings !== undefined) {
    let forms: ReturnType<typeof settings.describe> | undefined
    try {
      forms = settings.describe()
    } catch (_missingSettingsSection) {
      // A provider whose settings section is not loaded falls back to directory and built-in defaults.
    }
    const form = forms?.find(entry => entry.ns === directoryEntry.settingsNs)
    const profile = readNestedPath(form?.value, directoryEntry.settingsPath)
    if (typeof profile?.baseURL === 'string' && profile.baseURL.trim().length > 0) {
      profileBaseURL = profile.baseURL.trim()
    }
    if (typeof profile?.apiKeyEnv === 'string' && profile.apiKeyEnv.trim().length > 0) {
      profileApiKeyEnv = profile.apiKeyEnv.trim()
    }
  }

  const baseURL = explicitBaseURL
    ?? profileBaseURL
    ?? directoryEntry?.defaultBaseURL
    ?? builtin?.baseURL

  const refSet = new Set<string>()
  for (const candidate of [
    explicitEnv,
    profileApiKeyEnv,
    ...(directoryEntry?.nativeAuth?.env ?? []),
    builtin?.apiKeyEnv,
  ]) {
    if (candidate !== undefined && isCredentialRefName(candidate)) refSet.add(candidate)
  }

  const recordKey = directoryEntry !== undefined
    && isCredentialKeySegment(directoryEntry.settingsNs)
    && isCredentialKeySegment(llmProvider)
    ? { scope: directoryEntry.settingsNs, id: llmProvider }
    : undefined

  return {
    llmProvider,
    model,
    baseURL,
    refCandidates: [...refSet],
    recordKey,
  }
}

/**
 * Inspect whether the selected OpenAI-compatible provider has both a base URL and a configured credential.
 * Never reads or logs raw secret values when `ctx.credentials` is mounted.
 * @param ctx - Host context.
 * @param config - live cloud speech config.
 * @returns true when both endpoint and credential are ready for transcription.
 */
export async function isCloudProviderConfigured(ctx: Context, config: Config): Promise<boolean> {
  const lookup = inspectProviderLookup(ctx, config)
  if (lookup.baseURL === undefined || lookup.model.length === 0) return false
  for (const refName of lookup.refCandidates) {
    if (await credentialRefConfigured(ctx, credentialRef(refName))) return true
  }
  const credentials = ctx.get('credentials')
  if (credentials !== undefined && lookup.recordKey !== undefined) {
    const info = await credentials.describeRecord(credentialKey(lookup.recordKey.scope, lookup.recordKey.id))
    if (info.configured) return true
  }
  return false
}

/**
 * Resolve endpoint URL and active API key for one transcription call through `ctx.credentials`.
 * Throws {@link SpeechTranscriptionError} with `sign-in-required` or `api-key-invalid` when missing or unusable.
 * @param ctx - Host context.
 * @param config - live cloud speech config.
 * @returns resolved endpoint, model, and API key for this request only.
 */
export async function resolveCloudTarget(ctx: Context, config: Config): Promise<ResolvedCloudTarget> {
  const lookup = inspectProviderLookup(ctx, config)
  if (lookup.baseURL === undefined) {
    throw new SpeechTranscriptionError(
      'service-unavailable',
      `No base URL is configured for speech provider "${lookup.llmProvider}". Configure it in Settings -> Models or set baseURL.`,
    )
  }
  let endpoint: string
  try {
    endpoint = buildTranscriptionsEndpoint(lookup.baseURL)
  } catch (error) {
    throw new SpeechTranscriptionError(
      'service-unavailable',
      `Invalid base URL configured for speech provider "${lookup.llmProvider}".`,
      { cause: error },
    )
  }

  let rawSecret: string | undefined
  for (const refName of lookup.refCandidates) {
    const resolved = await resolveCredentialRef(ctx, credentialRef(refName))
    if (resolved !== undefined && resolved.length > 0) {
      rawSecret = resolved
      break
    }
  }
  if (rawSecret === undefined && lookup.recordKey !== undefined) {
    const record = await ctx.get('credentials')?.readRecord(
      credentialKey(lookup.recordKey.scope, lookup.recordKey.id),
    )
    if (record?.kind === 'api-key' && typeof record.key === 'string' && record.key.length > 0) {
      rawSecret = record.key
    }
  }
  if (rawSecret === undefined) {
    throw new SpeechTranscriptionError(
      'sign-in-required',
      `Cloud speech recognition requires an API key for "${lookup.llmProvider}" in Settings -> Models.`,
    )
  }
  const firstEntry = splitCredentialEntries(rawSecret)[0]
  if (firstEntry === undefined) {
    throw new SpeechTranscriptionError(
      'api-key-invalid',
      `The configured API key for "${lookup.llmProvider}" is empty.`,
    )
  }
  const normalized = normalizeApiKey(firstEntry)
  if (!normalized.ok) {
    throw new SpeechTranscriptionError(
      'api-key-invalid',
      `The configured API key for "${lookup.llmProvider}" is invalid (${normalized.reason}).`,
    )
  }
  return {
    llmProvider: lookup.llmProvider,
    model: lookup.model,
    endpoint,
    apiKey: normalized.value,
  }
}
