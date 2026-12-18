
/** Approval dictionary key union. */
export type ApprovalKey = keyof typeof en

/** English dictionary, checked against the Chinese key set. */
export const en = {
  waiting: 'Waiting for approval',
  'detail.aria': 'Approval details',
  escalation: 'Tool {toolName} requests privileged execution',
  reject: 'Reject',
  rejectCountdown: 'Reject ({seconds}s)',
  allow: 'Allow',
  allowOnce: 'Allow once',
  rememberChoice: 'Remember my choice',
  rememberChoiceForApp: 'Remember my choice for this app',
} satisfies Record<ApprovalKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'waiting': '承認待ち',
  'detail.aria': '承認の詳細',
  'escalation': 'ツール {toolName} が特権実行を要求しています',
  'reject': '拒否',
  'rejectCountdown': '拒否 ({seconds}s)',
  'allow': '許可',
  'allowOnce': '1 回だけ許可',
  'rememberChoice': '選択を記憶する',
  'rememberChoiceForApp': 'このアプリの選択を記憶する',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  waiting: "En attente d'approbation",
  'detail.aria': "Détails de l'approbation",
  escalation: "L'outil {toolName} demande une exécution privilégiée",
  reject: 'Rejeter',
  rejectCountdown: 'Rejeter ({seconds}s)',
  allow: 'Autoriser',
  allowOnce: 'Autoriser une fois',
  rememberChoice: 'Mémoriser mon choix',
  rememberChoiceForApp: 'Mémoriser mon choix pour cette application',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  waiting: 'Ожидание одобрения',
  'detail.aria': 'Детали утверждения',
  escalation: 'Инструмент {toolName} запрашивает привилегированное выполнение',
  reject: 'Отклонить',
  rejectCountdown: 'Отклонить ({seconds}s)',
  allow: 'Разрешить',
  allowOnce: 'Разрешить один раз',
  rememberChoice: 'Запомнить мой выбор',
  rememberChoiceForApp: 'Запомнить мой выбор для этого приложения',
} satisfies Record<keyof typeof en, string>
