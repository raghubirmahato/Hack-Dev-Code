/** Safe DOM fallback status and controls for Live talk when the native Desktop overlay bridge is unavailable. */
import { useCallback } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import { Button } from '@hackdevcode/dsh-client-ui-primitives/client'
import { NS, type VoiceKey } from './locales.ts'
import type { VoiceLiveTalkView } from './VoiceInput.tsx'
import css from './VoiceInput.module.css'

/** Host calls and observable state injected into the shell overlay fallback. */
export interface LiveOverlayFallbackFace {
  /** True inside the Electron Desktop shell, where the native click-through overlay replaces this DOM fallback. */
  readonly desktopOverlayAvailable: boolean
  readonly hooks: {
    /** Live talk status snapshot mirrored from the active voice session. */
    readonly liveTalk: HostObservable<VoiceLiveTalkView>
  }
  /** Pause capture and speech while keeping the session active. */
  pauseLiveTalk(): Promise<void>
  /** Reopen capture after a pause or takeover. */
  resumeLiveTalk(): Promise<void>
  /** Give control back to the person and keep microphone and speech silent. */
  takeOverLiveTalk(): Promise<void>
  /** End Live talk and persist the Host stop gate for Computer Use. */
  stopLiveTalk(): Promise<void>
}

const PHASE_LABEL_KEYS: Record<VoiceLiveTalkView['phase'], VoiceKey> = {
  idle: 'live.button',
  listening: 'live.phase.listening',
  thinking: 'live.phase.thinking',
  working: 'live.phase.working',
  speaking: 'live.phase.speaking',
}

/**
 * Render compact Live talk status and Pause/Resume/Take over/Stop controls in the shell overlay slot when the
 * native Desktop overlay bridge is absent; render nothing while Live talk is inactive or in the Desktop shell.
 */
export function LiveOverlayFallback({
  desktopOverlayAvailable, useLiveTalk, pauseLiveTalk, resumeLiveTalk, takeOverLiveTalk, stopLiveTalk, t,
}: PropsRuntime<'shell.overlay'> & InjectFace<LiveOverlayFallbackFace> & PropsLocale<typeof NS>) {
  const live = useLiveTalk(value => value)
  const pause = useCallback(() => { void pauseLiveTalk() }, [pauseLiveTalk])
  const resume = useCallback(() => { void resumeLiveTalk() }, [resumeLiveTalk])
  const takeOver = useCallback(() => { void takeOverLiveTalk() }, [takeOverLiveTalk])
  const stop = useCallback(() => { void stopLiveTalk() }, [stopLiveTalk])
  if (desktopOverlayAvailable || !live.active) return null
  const paused = live.paused === true || live.takeover === true
  const stopped = live.stopped === true
  let statusLabel = t(PHASE_LABEL_KEYS[live.phase])
  if (stopped) statusLabel = t('live.status.stopped')
  else if (live.takeover === true) statusLabel = t('live.status.takeover')
  else if (live.paused === true) statusLabel = t('live.status.paused')
  else if (live.speculation === 'running') statusLabel = t('live.status.speculating')
  else if (live.statusText !== undefined && live.statusText.length > 0) statusLabel = live.statusText
  return <aside className={css.liveFallback} role="region" aria-label={t('live.overlay.label')} data-live-overlay="fallback">
    <span className={css.liveFallbackStatus} role="status">{statusLabel}</span>
    <span className={css.liveFallbackActions}>
      <Button type="button" size="sm" variant="ghost" aria-label={t('live.pause')} disabled={paused || stopped}
        onClick={pause}>{t('live.action.pause')}</Button>
      <Button type="button" size="sm" variant={paused && !stopped ? 'primary' : 'ghost'} aria-label={t('live.resume')}
        disabled={!paused || stopped} onClick={resume}>{t('live.action.resume')}</Button>
      <Button type="button" size="sm" variant="ghost" aria-label={t('live.takeover')}
        disabled={live.takeover === true || stopped}
        onClick={takeOver}>{t('live.action.takeover')}</Button>
      <Button type="button" size="sm" variant="ghost" aria-label={t('live.stop')} disabled={stopped}
        onClick={stop}>{t('live.action.stop')}</Button>
    </span>
  </aside>
}
