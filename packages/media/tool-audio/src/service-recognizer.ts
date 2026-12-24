/**
 * Recognition of files with the speech model that dictation and Live talk use. That one knows many more languages and
 * makes far fewer mistakes than the small model this package can download for itself, which remains for deployments
 * without the speech service.
 * @module @hackdevcode/dsh-tool-audio/service-recognizer
 */
import { encodePcm16Wav } from './decode.ts'
import type { AudioRecognizer } from './transcribe.ts'

/** Phases in which a provider takes a recording without a download or a question to the person. */
const READY: ReadonlySet<string> = new Set(['ready', 'standby', 'waking'])

/** One provider as the speech service describes it. */
interface ProviderView {
  readonly id: string
  readonly name: string
  readonly location: string
  readonly languages: readonly string[]
  readonly preparation: { readonly phase: string }
}

/** The part of the optional `speechToText` service used here. */
export interface LocalSpeechService {
  snapshot(): { readonly providers: readonly ProviderView[]; readonly selection: { readonly providerId: string } }
  resolve(request: { readonly audio: Uint8Array; readonly providerId: string; readonly language: string }): unknown
  transcribe(spec: unknown, signal: AbortSignal): Promise<{ readonly text: string }>
}

/** A recognizer with the name of the model behind it. */
export interface NamedRecognizer extends AudioRecognizer {
  readonly name: string
}

/**
 * Take the speech service's model, if one that runs on this computer is ready. A file is never sent to a cloud
 * recognizer: the person chose that one for what they dictate, not for every file an agent opens.
 * @param service - the mounted `speechToText` service, or undefined.
 * @param language - ISO code of the spoken language; empty to detect it.
 * @param signal - stops recognition.
 * @returns the recognizer, or undefined when only this package's own model is left.
 */
export function serviceRecognizer(
  service: LocalSpeechService | undefined, language: string, signal: AbortSignal,
): NamedRecognizer | undefined {
  if (service === undefined) return undefined
  const { providers, selection } = service.snapshot()
  const usable = providers.filter(one => one.location === 'host-local' && READY.has(one.preparation.phase)
    && (language === '' || one.languages.includes(language)))
  const chosen = usable.find(one => one.id === selection.providerId) ?? usable[0]
  if (chosen === undefined) return undefined
  return {
    name: chosen.name,
    recognize: async (samples, sampleRate) => {
      const audio = encodePcm16Wav(samples, sampleRate)
      const spec = service.resolve({ audio, providerId: chosen.id, language: language === '' ? 'auto' : language })
      return (await service.transcribe(spec, signal)).text
    },
  }
}
