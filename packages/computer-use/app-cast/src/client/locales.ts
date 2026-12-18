/** Locale-owned application casting controls. */
import { assertNever } from '@hackdevcode/dsh-util-values'
import type { AppCastFailureCode } from '../types.ts'

/** en preview controls. */
export const en = {
  title: 'Application cast',
  active: 'Operating',
  close: 'Close {name}',
  openPermissions: 'Open permissions',
  retry: 'Retry',
  failureScreenRecordingRequired: 'Allow Screen Recording for DSH Computer Use to preview windows',
  failureUnavailable: 'Live previews are unavailable in this Desktop',
  failureCapture: 'The preview could not start',
  failureDisplay: 'The preview picture could not be shown',
}
/** Registered preview strings. */
export type AppCastKey = keyof typeof en
/** de preview controls. */
export const de: Record<AppCastKey, string> = {
  title: 'Anwendungsansicht',
  active: 'In Bearbeitung',
  close: '{name} schließen',
  openPermissions: 'Berechtigungen öffnen',
  retry: 'Erneut versuchen',
  failureScreenRecordingRequired: 'Erlaube DSH Computer Use die Bildschirmaufzeichnung, um Fenster anzuzeigen',
  failureUnavailable: 'Live-Vorschauen sind in diesem Desktop nicht verfügbar',
  failureCapture: 'Die Vorschau konnte nicht starten',
  failureDisplay: 'Das Vorschaubild konnte nicht angezeigt werden',
}
/** fr preview controls. */
export const fr: Record<AppCastKey, string> = {
  title: 'Aperçu de l’application',
  active: 'En cours',
  close: 'Fermer {name}',
  openPermissions: 'Ouvrir les autorisations',
  retry: 'Réessayer',
  failureScreenRecordingRequired: 'Autorisez l’enregistrement d’écran de DSH Computer Use pour afficher des fenêtres',
  failureUnavailable: 'Les aperçus en direct ne sont pas disponibles dans ce Desktop',
  failureCapture: 'L’aperçu n’a pas pu démarrer',
  failureDisplay: 'L’image de l’aperçu n’a pas pu être affichée',
}
/** pt preview controls. */
export const pt: Record<AppCastKey, string> = {
  title: 'Vista da aplicação',
  active: 'Em utilização',
  close: 'Fechar {name}',
  openPermissions: 'Abrir permissões',
  retry: 'Tentar novamente',
  failureScreenRecordingRequired: 'Permita a gravação de tela do DSH Computer Use para mostrar janelas',
  failureUnavailable: 'As pré-visualizações ao vivo não estão disponíveis neste Desktop',
  failureCapture: 'Não foi possível iniciar a pré-visualização',
  failureDisplay: 'Não foi possível mostrar a imagem da pré-visualização',
}
/**
 * Locale key naming what the person has to do about a failed capture.
 * @param code Classification of the failure.
 * @returns The key of the failure notice.
 */
export function failureKey(code: AppCastFailureCode): AppCastKey {
  switch (code) {
    case 'screen-recording-required': return 'failureScreenRecordingRequired'
    case 'capture-unavailable': return 'failureUnavailable'
    case 'capture-failed': return 'failureCapture'
    /* v8 ignore next -- the generated Remote codec validates this closed union. */
    default: return assertNever(code)
  }
}
