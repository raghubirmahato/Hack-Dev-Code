/** Deployment configuration for the managed local Whisper recognizer. */
import z from '@hackdevcode/schemastery'
import { MAX_TIMER_DELAY_MS } from '@hackdevcode/dsh-timeout'

/** Supported multilingual Whisper model sizes (all INT8 ONNX exports). */
export type WhisperModelVariant = 'turbo' | 'large-v3' | 'medium' | 'small'

/** Local runtime, inference, and retention settings for Whisper. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Whisper model variant; `small` balances multilingual accuracy and CPU latency on local machines. */
  model: WhisperModelVariant
  /**
   * Transcribe with Whisper tiny first and keep its text for plausible English, so English answers in about 0.15 s;
   * other languages and doubtful English use `model`. Downloads tiny (about 104 MB) beside the main model.
   */
  fastEnglish: boolean
  /**
   * Transcribe English and Hindi with tinyasr (Apache-2.0, about 71 MB for both), which is more accurate than the
   * Whisper routes and far better in noise, and identify the language with it. Used when `languageCandidates` names
   * only `en`, `hi` and `ne`. The files are downloaded in the background; `fastEnglish` and the Hindi model of
   * `indicModels` are then not needed and not downloaded.
   */
  tinyModels: boolean
  /**
   * Transcribe Hindi and Nepali with one small model each (AI4Bharat IndicConformer, about 138 MB per language), which
   * hear these languages far better than Whisper. Used when Hindi or Nepali is asked for, or detected among
   * `languageCandidates`; downloaded in the background only when those candidates or no candidates allow them.
   */
  indicModels: boolean
  /**
   * Languages automatic detection may choose from, as Whisper codes such as `en`, `hi` and `ne`; empty lets it choose
   * any language. Applies only when the language is `auto`, so speech that switches between these languages is not
   * labelled as a neighbouring one.
   */
  languageCandidates: string[]
  /** Absolute directory for verified ONNX models. */
  dataRoot: string
  /** Existing directory containing encoder, decoder, and tokens files; omission downloads verified files. */
  modelDirectory?: string | undefined
  /** Existing Silero VAD v5 ONNX file; omission downloads the verified model. */
  vadModelPath?: string | undefined
  /** Explicit Hugging Face-compatible origin; bypasses automatic selection and public fallback. */
  modelOrigin?: string | undefined
  /** Hugging Face-compatible origins compared before downloading each missing asset. */
  modelOrigins: string[]
  /** Deadline for concurrent HEAD probes, including redirects to the actual asset. */
  modelProbeTimeoutMs: number
  /** CPU intra-operation thread count. */
  threads: number
  /** Maximum speech segment length passed to each Whisper call (at most 30 seconds). */
  segmentSeconds: number
  /** Silero v5 speech probability threshold. */
  vadThreshold: number
  /** Minimum speech duration retained by VAD. */
  minSpeechSeconds: number
  /** Silence separating two speech segments. */
  minSilenceSeconds: number
  /** Recording audio restored ahead of the first VAD segment; zero disables it. */
  vadOnsetPaddingSeconds: number
  /** Trailing padding frames passed to Whisper (`-1` lets sherpa-onnx use its default). */
  tailPaddings: number
  /** Maximum decoded WAV bytes accepted by the private worker. */
  maxAudioBytes: number
  /** Deadline for runtime preparation and cold model loading. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the worker is ready. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the worker; zero keeps it warm. */
  idleTimeoutMs: number
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained worker diagnostic bytes. */
  maxLogBytes: number
  /** Maximum transcript response bytes. */
  maxResponseBytes: number
  /** Minimum interval between intermediate download progress notifications. */
  progressIntervalMs: number
}

/** Validate deployment-varying runtime choices at plugin activation. */
export const Config: z<Partial<Config>, Config> = z.object({
  providerId: z.string().min(1).default('whisper-local'),
  model: z.union(['turbo', 'large-v3', 'medium', 'small']).default('small'),
  fastEnglish: z.boolean().default(true),
  tinyModels: z.boolean().default(true),
  indicModels: z.boolean().default(true),
  languageCandidates: z.array(z.string().pattern(/^[a-z]{2,3}$/)).default([]),
  dataRoot: z.string().min(1).required(),
  modelDirectory: z.union([z.string().min(1), z.const(undefined)]),
  vadModelPath: z.union([z.string().min(1), z.const(undefined)]),
  modelOrigin: z.union([z.string().pattern(/^https?:\/\/[^/\s?#@]+\/?$/), z.const(undefined)]),
  modelOrigins: z.array(z.string().pattern(/^https?:\/\/[^/\s?#@]+\/?$/)).min(1)
    .default(['https://huggingface.co', 'https://hf-mirror.com']),
  modelProbeTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3000),
  threads: z.natural().min(1).default(4),
  segmentSeconds: z.number().min(1).max(30).default(30),
  vadThreshold: z.number().min(0).max(1).default(0.5),
  minSpeechSeconds: z.number().min(0).default(0.12),
  minSilenceSeconds: z.number().min(0.01).default(0.5),
  vadOnsetPaddingSeconds: z.number().min(0).max(1).default(0.3),
  tailPaddings: z.number().step(1).min(-1).max(4000).default(-1),
  maxAudioBytes: z.natural().min(46).default(16 * 1024 * 1024),
  prepareTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3_600_000),
  inferenceTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(180_000),
  idleTimeoutMs: z.natural().max(MAX_TIMER_DELAY_MS).default(300_000),
  maxPending: z.natural().min(1).default(4),
  graceMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1000),
  maxLogBytes: z.natural().min(1).default(64 * 1024),
  maxResponseBytes: z.natural().min(1).default(128 * 1024),
  progressIntervalMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(100),
})
