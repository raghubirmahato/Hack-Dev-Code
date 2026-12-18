/** The Models page row that chooses how images reach models that accept text only. */

import { useCallback } from 'react'
import { Switch } from '@hackdevcode/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@hackdevcode/dsh-client-ui-slots/client'
import {
  CHOICE_AUTO, CHOICE_OCR, CHOICE_OFF, type ImageDescriberFace,
} from './image-describer-controller.ts'
import styles from './ModelsSection.module.css'

/** Props the renderer binds for the row. */
export type ImageDescriberRowProps = PropsLocale<'settings.models'> & InjectFace<ImageDescriberFace>

/**
 * Render the describer choice and the OCR fallback switch, or nothing while the Host does not serve the settings.
 * @param props - locale copy, the row snapshot and its actions.
 * @returns the row.
 */
export function ImageDescriberRow(props: ImageDescriberRowProps) {
  const { t, setOcrFallback } = props
  const state = props.useImageDescriber(snapshot => snapshot)
  const onOcrFallbackChange = useCallback((on: boolean) => { setOcrFallback(on) }, [setOcrFallback])
  if (!state.available) return null
  const disabled = !state.writable || state.saving
  const modelChosen = state.choice !== CHOICE_AUTO && state.choice !== CHOICE_OCR && state.choice !== CHOICE_OFF
  return (
    <div className={styles['addBlock']} role="group" aria-label={t('imageDescriberTitle')}>
      <h3 className={styles['title']}>{t('imageDescriberTitle')}</h3>
      <p className={styles['intro']}>{t('imageDescriberHint')}</p>
      <label className={styles['field']}>
        <span className={styles['fieldLabel']}>{t('imageDescriberChoice')}</span>
        <select
          className={`${styles['input']} ${styles['selectInput']} ${styles['imageDescriberSelect']}`}
          value={state.choice}
          disabled={disabled}
          onChange={(event) => { props.choose(event.target.value) }}
        >
          <option value={CHOICE_AUTO}>{t('imageDescriberAuto')}</option>
          <option value={CHOICE_OCR}>{t('imageDescriberOcr')}</option>
          <option value={CHOICE_OFF}>{t('imageDescriberOff')}</option>
          {state.models.length > 0
            ? (
              <optgroup label={t('imageDescriberModels')}>
                {state.models.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.missing === true
                      ? t('imageDescriberMissing', { provider: option.provider, model: option.model })
                      : `${option.provider} / ${option.model}`}
                  </option>
                ))}
              </optgroup>
            )
            : null}
        </select>
      </label>
      {state.choice === CHOICE_AUTO || modelChosen
        ? (
          <div className={styles['fieldLabel']}>
            <Switch
              checked={state.ocrFallback}
              label={t('imageDescriberOcrFallback')}
              disabled={disabled}
              onChange={onOcrFallbackChange}
            />
            <span aria-hidden="true">{t('imageDescriberOcrFallback')}</span>
          </div>
        )
        : null}
      {state.catalogStatus === 'error'
        ? (
          <p className={styles['error']}>
            {t('imageDescriberCatalogError')}
            {' '}
            <button type="button" className={styles['linkButton']} onClick={props.retryCatalog}>{t('imageDescriberRetry')}</button>
          </p>
        )
        : null}
      {state.writable ? null : <p className={styles['notice']}>{t('imageDescriberReadOnly')}</p>}
      {state.saving ? <p className={styles['intro']}>{t('imageDescriberSaving')}</p> : null}
      {state.failed ? <p className={styles['error']}>{t('imageDescriberFailed')}</p> : null}
    </div>
  )
}
