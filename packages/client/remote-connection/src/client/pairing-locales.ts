/** Copy for Remote connection settings and owner approval. */
export const en = {
  'pairing.title': 'Pairing requests',
  'pairing.description': 'Open this app on the other device and request pairing. Compare the codes before approving.',
  'pairing.permission': 'Approval gives that browser full access to this app, including approving other devices.',
  'pairing.code': 'Pairing code',
  'pairing.sourceIp': 'Source IP',
  'pairing.sourceIpUnknown': 'Unknown',
  'pairing.approve': 'Approve',
  'pairing.deny': 'Deny',
  'pairing.retry': 'Retry',
  'pairing.loading': 'Loading pairing requests',
  'pairing.readFailed': 'Could not load requests. Retry to refresh the list.',
  'pairing.approved': 'Request approved',
  'pairing.denied': 'Request denied',
  'pairing.unavailable': 'This request is no longer awaiting approval',
  'pairing.failed': 'Could not confirm your decision. Refresh the list before trying again.',
} as const

/** Keys shared by the pairing dictionaries. */
export type PairingLocaleKey = keyof typeof en
/** Japanese pairing copy. */
export const ja: Record<PairingLocaleKey, string> = {
  'pairing.sourceIp': '接続元 IP', 'pairing.sourceIpUnknown': '不明',
  'pairing.title': 'ペアリング申請', 'pairing.description': '別のデバイスでこのアプリを開き、ペアリングを申請してください。承認する前に両方のコードを照合してください。',
  'pairing.permission': '承認すると、そのブラウザーはこのアプリへのフルアクセス権を得て、他のデバイスも承認できます。',
  'pairing.code': 'ペアリングコード', 'pairing.approve': '承認', 'pairing.deny': '拒否', 'pairing.retry': '再試行', 'pairing.loading': 'ペアリング申請を読み込み中',
  'pairing.readFailed': '申請を読み込めませんでした。再試行して一覧を更新してください。', 'pairing.approved': '申請を承認しました', 'pairing.denied': '申請を拒否しました',
  'pairing.unavailable': 'この申請は承認待ちではありません', 'pairing.failed': '審査結果を確認できませんでした。一覧を更新してから再試行してください。',
}
/** French pairing copy. */
export const fr: Record<PairingLocaleKey, string> = {
  'pairing.sourceIp': 'IP source', 'pairing.sourceIpUnknown': 'Inconnue',
  'pairing.title': 'Demandes d’association', 'pairing.description': 'Ouvrez cette application sur l’autre appareil et demandez une association. Comparez les codes avant d’approuver.',
  'pairing.permission': 'L’approbation donne à ce navigateur un accès complet à cette application, y compris la possibilité d’approuver d’autres appareils.',
  'pairing.code': 'Code d’association', 'pairing.approve': 'Approuver', 'pairing.deny': 'Refuser', 'pairing.retry': 'Réessayer', 'pairing.loading': 'Chargement des demandes d’association',
  'pairing.readFailed': 'Impossible de charger les demandes. Réessayez pour actualiser la liste.', 'pairing.approved': 'Demande approuvée', 'pairing.denied': 'Demande refusée',
  'pairing.unavailable': 'Cette demande n’est plus en attente d’approbation', 'pairing.failed': 'Impossible de confirmer votre décision. Actualisez la liste avant de réessayer.',
}
/** Russian pairing copy. */
export const ru: Record<PairingLocaleKey, string> = {
  'pairing.sourceIp': 'IP-адрес источника', 'pairing.sourceIpUnknown': 'Неизвестен',
  'pairing.title': 'Запросы на сопряжение', 'pairing.description': 'Откройте приложение на другом устройстве и запросите сопряжение. Перед одобрением сравните коды.',
  'pairing.permission': 'Одобрение предоставляет этому браузеру полный доступ к приложению, включая возможность одобрять другие устройства.',
  'pairing.code': 'Код сопряжения', 'pairing.approve': 'Одобрить', 'pairing.deny': 'Отклонить', 'pairing.retry': 'Повторить', 'pairing.loading': 'Загрузка запросов на сопряжение',
  'pairing.readFailed': 'Не удалось загрузить запросы. Повторите попытку, чтобы обновить список.', 'pairing.approved': 'Запрос одобрен', 'pairing.denied': 'Запрос отклонён',
  'pairing.unavailable': 'Этот запрос больше не ожидает одобрения', 'pairing.failed': 'Не удалось подтвердить решение. Обновите список перед повторной попыткой.',
}
