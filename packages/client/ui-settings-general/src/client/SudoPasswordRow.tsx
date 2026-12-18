/** General Settings control for the sudo password agents use on a Linux Host. */
import { useCallback, useEffect, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { Button, Input } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@hackdevcode/dsh-client-ui-slots/client'
import type { SudoCheckResult, SudoStatus } from '@hackdevcode/dsh-shell-sudo/types'
import css from './CustomInstructionsRow.module.css'

/** Host operations the row is given. */
export interface SudoPasswordRowInjected {
  /** Read where sudo stands. */
  loadStatus: () => Promise<SudoStatus>
  /** Check a password with sudo and save it when sudo accepts it. */
  save: (password: string) => Promise<SudoCheckResult>
  /** Check the saved password with sudo again. */
  check: () => Promise<SudoCheckResult>
  /** Forget the saved password. */
  remove: () => Promise<void>
}

/** Props the renderer binds for the row. */
export type SudoPasswordRowProps =
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<SudoPasswordRowInjected>

/** What the row last did, for its status line. */
type Activity =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'saved' }
  | { kind: 'checked' }
  | { kind: 'removed' }
  | { kind: 'failed'; message: string }

/** Whether the Host does not serve the shellSudo remote, for example on a non-Linux Host or without the plugin. */
function unavailableSudo(error: unknown): boolean {
  return error instanceof Error && (/\bHTTP 404\b/u.test(error.message) || error.message.includes('is no longer mounted'))
}

/**
 * Render the sudo password control: what is saved, a password field that is checked with sudo before it is saved,
 * and check and remove actions. The saved password is never shown or sent back to the page.
 * @param props - Host operations and localized copy.
 * @returns the General Settings row.
 */
export function SudoPasswordRow({ loadStatus, save, check, remove, t }: SudoPasswordRowProps) {
  const [status, setStatus] = useState<SudoStatus | undefined>()
  const [draft, setDraft] = useState('')
  const [activity, setActivity] = useState<Activity>({ kind: 'idle' })
  const reload = useCallback(async () => {
    try {
      setStatus(await loadStatus())
    } catch (error) {
      if (unavailableSudo(error)) {
        setStatus(undefined)
        return
      }
      setActivity({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }, [loadStatus])
  useEffect(() => { void reload() }, [reload])
  const busy = activity.kind === 'busy'
  const outcome = useCallback(async (run: () => Promise<SudoCheckResult>, done: Activity): Promise<void> => {
    setActivity({ kind: 'busy' })
    try {
      const result = await run()
      setActivity(result.ok ? done : { kind: 'failed', message: result.message })
      if (result.ok) setDraft('')
    } catch (error) {
      if (unavailableSudo(error)) {
        setStatus(undefined)
        return
      }
      setActivity({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
    await reload()
  }, [reload])
  const submit = useCallback((): void => { void outcome(() => save(draft), { kind: 'saved' }) }, [draft, outcome, save])
  const checkSaved = useCallback((): void => { void outcome(check, { kind: 'checked' }) }, [check, outcome])
  const forget = useCallback((): void => {
    setActivity({ kind: 'busy' })
    void (async () => {
      try {
        await remove()
        setActivity({ kind: 'removed' })
      } catch (error) {
        if (unavailableSudo(error)) {
          setStatus(undefined)
          return
        }
        setActivity({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
      }
      await reload()
    })()
  }, [reload, remove])
  const handleDraftChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setDraft(event.target.value)
    setActivity({ kind: 'idle' })
  }, [])
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && draft.length > 0 && !busy) {
      event.preventDefault()
      submit()
    }
  }, [busy, draft.length, submit])
  if (status === undefined || status.state === 'no-sudo') {
    return status?.state === 'no-sudo'
      ? <div className={css.row}>
        <div className={css.title}>{t('sudo.title')}</div>
        <div className={css.description}>{t('sudo.noSudo')}</div>
      </div>
      : null
  }
  const saved = status.state !== 'unconfigured'
  let stateKey: 'sudo.state.ready' | 'sudo.state.rejected' | 'sudo.state.unconfigured' = 'sudo.state.unconfigured'
  if (status.state === 'ready') stateKey = 'sudo.state.ready'
  else if (status.state === 'rejected') stateKey = 'sudo.state.rejected'
  return <div className={css.row}>
    <div className={css.title}>{t('sudo.title')}</div>
    <div className={css.description}>{t('sudo.description', { user: status.user })}</div>
    <div role="status" className={status.state === 'rejected' ? css.counterOver : css.counter}>
      {t(stateKey)}
    </div>
    <Input
      type="password"
      autoComplete="off"
      aria-label={t('sudo.inputLabel')}
      placeholder={t(saved ? 'sudo.placeholderReplace' : 'sudo.placeholder')}
      value={draft}
      disabled={busy}
      onChange={handleDraftChange}
      onKeyDown={handleKeyDown}
    />
    <div className={css.hint}>{t('sudo.hint')}</div>
    <div className={css.footer}>
      {busy && <span role="status" className={css.counter}>{t('sudo.checking')}</span>}
      {activity.kind === 'saved' && <span role="status" className={css.counter}>{t('sudo.saved')}</span>}
      {activity.kind === 'checked' && <span role="status" className={css.counter}>{t('sudo.checked')}</span>}
      {activity.kind === 'removed' && <span role="status" className={css.counter}>{t('sudo.removed')}</span>}
      {activity.kind === 'failed' && <span role="alert" className={css.counterOver}>{activity.message}</span>}
      <span className={css.actions}>
        <Button variant="ghost" size="sm" disabled={!saved || busy} onClick={forget}>{t('sudo.remove')}</Button>
        <Button variant="ghost" size="sm" disabled={!saved || busy} onClick={checkSaved}>
          {t('sudo.check')}
        </Button>
        <Button variant="primary" size="sm" disabled={draft.length === 0 || busy} onClick={submit}>{t('sudo.save')}</Button>
      </span>
    </div>
  </div>
}
