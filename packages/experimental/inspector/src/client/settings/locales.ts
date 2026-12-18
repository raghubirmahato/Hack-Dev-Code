/** Localized copy for the Inspector settings page. */

import type { SettingsFormLabels } from '@hackdevcode/dsh-client-ui-primitives/client'
/** Locale keys the settings page renders. */
export type InspectorSettingsLocaleKey = keyof typeof en

/** English copy, checked against the settings dictionary. */
export const en: Record<InspectorSettingsLocaleKey, string> = {
  summary: 'Choose what the inspector records and how it captures Host stalls.',
  networkSection: 'Network',
  stallSection: 'Stall capture',
  invalidHeartbeatOrder: 'Must be smaller than the stall threshold. Lower this value or raise the threshold.',
  invalidThresholdOrder: 'Must be larger than the heartbeat interval. Raise this value or lower the interval.',
  captureFetch: 'Record Host fetch requests',
  captureFetchHint: 'Records every Host fetch call with its request and response headers and bodies for the Network panel; turning it off keeps the requests already recorded.',
  traceSkill: 'Offer the inspector-trace skill',
  traceSkillHint: 'Adds the inspector-trace skill, which reads captured stalls, to the skill catalog of every Agent.',
  profileStalls: 'Capture Host stalls',
  profileStallsHint: 'Continuously profiles the Host main thread and keeps the CPU profile that covers each stall as a capture. The limits below apply only while this is on; turning it off deletes the captures already kept.',
  stallThreshold: 'Stall threshold (ms)',
  stallThresholdHint: 'A Host main thread that does not respond for longer than this counts as stalled.',
  stallHeartbeat: 'Heartbeat interval (ms)',
  stallHeartbeatHint: 'How often the Host main thread is checked for a stall. Must be smaller than the stall threshold; a smaller interval measures stall length more precisely.',
  stallWindow: 'Profile window (ms)',
  stallWindowHint: 'While no stall occurs, the profile restarts after this long, so a capture includes at most about this much time before its stall.',
  stallMaxCapture: 'Capture ongoing stalls after (ms)',
  stallMaxCaptureHint: 'A stall is normally captured when it ends. One still in progress after this long is captured at that point, without waiting for it to end.',
  maxStallProfiles: 'Retained captures',
  maxStallProfilesHint: 'How many captures the inspector keeps, at most {max}; lowering it removes the oldest captures.',
  invalidDuration: 'Enter a whole number of milliseconds, at least 1, or leave blank to use the default.',
  invalidMaxProfiles: 'Enter a whole number from 1 to {max}, or leave blank to use the default.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Inspector settings page copy. */
    inspectorSettings: InspectorSettingsLocaleKey
  }
}

/**
 * The form frame's copy, read from this page's dictionary.
 * @param t - The page's locale reader.
 * @returns The labels the shared settings form renders.
 */
export function formLabels(t: (key: InspectorSettingsLocaleKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  summary: 'インスペクターが記録する内容と、Host のストールをキャプチャする方法を選択します。',
  networkSection: 'ネットワーク',
  stallSection: 'ストールのキャプチャ',
  invalidHeartbeatOrder: 'ストールのしきい値より小さくする必要があります。この値を下げるか、しきい値を上げてください。',
  invalidThresholdOrder: 'ハートビート間隔より大きくする必要があります。この値を上げるか、間隔を下げてください。',
  captureFetch: 'Host の fetch リクエストを記録',
  captureFetchHint: 'Host の fetch 呼び出しを、リクエストとレスポンスのヘッダーおよび本文を含めてすべて記録し、Network パネルに表示します。オフにしても記録済みのリクエストは残ります。',
  traceSkill: 'inspector-trace スキルを提供',
  traceSkillHint: 'キャプチャ済みのストールを読み取る inspector-trace スキルを、すべての Agent のスキルカタログに追加します。',
  profileStalls: 'Host のストールをキャプチャ',
  profileStallsHint: 'Host メインスレッドを継続的にプロファイルし、各ストールを含む CPU プロファイルをキャプチャとして保持します。下の各値はオンの間だけ適用されます。オフにすると保持済みのキャプチャは削除されます。',
  stallThreshold: 'ストールのしきい値（ミリ秒）',
  stallThresholdHint: 'Host メインスレッドがこの時間を超えて応答しない場合にストールと見なします。',
  stallHeartbeat: 'ハートビート間隔（ミリ秒）',
  stallHeartbeatHint: 'Host メインスレッドのストールを確認する間隔です。ストールのしきい値より小さくする必要があります。間隔が小さいほどストールの長さを正確に測定できます。',
  stallWindow: 'プロファイルウィンドウ（ミリ秒）',
  stallWindowHint: 'ストールが発生しない間、プロファイルはこの時間ごとに再開されるため、キャプチャに含まれるストール前の時間は最大でおよそこの長さです。',
  stallMaxCapture: '継続中のストールをキャプチャするまでの時間（ミリ秒）',
  stallMaxCaptureHint: 'ストールは通常、終了時にキャプチャされます。この時間が過ぎても続いているストールは、終了を待たずにその時点でキャプチャされます。',
  maxStallProfiles: '保持するキャプチャ数',
  maxStallProfilesHint: 'インスペクターが保持するキャプチャの数です（最大 {max}）。減らすと古いキャプチャから削除されます。',
  invalidDuration: '1 以上の整数をミリ秒単位で入力するか、空欄のままにするとデフォルトが使用されます。',
  invalidMaxProfiles: '1 から {max} までの整数を入力するか、空欄のままにするとデフォルトが使用されます。',
  overridden: '上書き済み',
  reset: 'デフォルトにリセット',
  readOnly: 'このデプロイメントでは設定は読み取り専用で保存されます。',
  unavailable: 'このプラグインは読み込まれていないため、現在設定できません。',
  save: '保存',
  saving: '保存中…',
  saveFailed: 'デプロイがこれらの値を受け付けませんでした。修正のために残されています。',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  summary: "Choisissez ce que l'inspecteur enregistre et comment il capture les blocages du Host.",
  networkSection: 'Réseau',
  stallSection: 'Capture des blocages',
  invalidHeartbeatOrder: 'Doit être inférieur au seuil de blocage. Réduisez cette valeur ou augmentez le seuil.',
  invalidThresholdOrder: "Doit être supérieur à l'intervalle de pulsation. Augmentez cette valeur ou réduisez l'intervalle.",
  captureFetch: 'Enregistrer les requêtes fetch du Host',
  captureFetchHint: 'Enregistre chaque appel fetch du Host avec les en-têtes et les corps de sa requête et de sa réponse pour le panneau Network ; la désactivation conserve les requêtes déjà enregistrées.',
  traceSkill: 'Proposer la compétence inspector-trace',
  traceSkillHint: 'Ajoute la compétence inspector-trace, qui lit les blocages capturés, au catalogue de compétences de chaque Agent.',
  profileStalls: 'Capturer les blocages du Host',
  profileStallsHint: "Profile en continu le thread principal du Host et conserve comme capture le profil CPU couvrant chaque blocage. Les limites ci-dessous ne s'appliquent que lorsque cette option est activée ; la désactiver supprime les captures déjà conservées.",
  stallThreshold: 'Seuil de blocage (ms)',
  stallThresholdHint: "Le thread principal du Host est considéré comme bloqué lorsqu'il ne répond pas pendant plus longtemps que cette durée.",
  stallHeartbeat: 'Intervalle de pulsation (ms)',
  stallHeartbeatHint: 'Fréquence à laquelle le thread principal du Host est vérifié pour détecter un blocage. Elle doit être inférieure au seuil de blocage ; un intervalle plus court mesure plus précisément la durée du blocage.',
  stallWindow: 'Fenêtre de profil (ms)',
  stallWindowHint: "Tant qu'aucun blocage ne se produit, le profil redémarre après cette durée ; une capture inclut donc au plus environ cette durée avant son blocage.",
  stallMaxCapture: 'Capturer les blocages en cours après (ms)',
  stallMaxCaptureHint: "Un blocage est normalement capturé lorsqu'il se termine. S'il est toujours en cours après cette durée, il est capturé à ce moment-là, sans attendre sa fin.",
  maxStallProfiles: 'Captures conservées',
  maxStallProfilesHint: "Nombre de captures que l'inspecteur conserve, {max} au maximum ; le réduire supprime les captures les plus anciennes.",
  invalidDuration: 'Entrez un nombre entier de millisecondes, au moins 1, ou laissez ce champ vide pour utiliser la valeur par défaut.',
  invalidMaxProfiles: 'Entrez un nombre entier de 1 à {max}, ou laissez ce champ vide pour utiliser la valeur par défaut.',
  overridden: 'Remplacé',
  reset: 'Réinitialiser aux valeurs par défaut',
  readOnly: 'Ce déploiement stocke les paramètres en lecture seule.',
  unavailable: "Ce plugin n'est pas chargé, il ne peut donc pas être configuré pour le moment.",
  save: 'Enregistrer',
  saving: 'Sauvegarde…',
  saveFailed: "Le déploiement n'a pas accepté ces valeurs ; ils vous ont été laissés à corriger.",
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  summary: 'Выберите, что записывает инспектор и как он записывает зависания Host.',
  networkSection: 'Сеть',
  stallSection: 'Запись зависаний',
  invalidHeartbeatOrder: 'Значение должно быть меньше порога зависания. Уменьшите его или увеличьте порог.',
  invalidThresholdOrder: 'Значение должно быть больше интервала контрольного сигнала. Увеличьте его или уменьшите интервал.',
  captureFetch: 'Записывать fetch-запросы Host',
  captureFetchHint: 'Записывает каждый вызов fetch на Host с заголовками и телами запроса и ответа для панели Network; после отключения уже записанные запросы сохраняются.',
  traceSkill: 'Предлагать навык inspector-trace',
  traceSkillHint: 'Добавляет навык inspector-trace, который читает записанные зависания, в каталог навыков каждого Agent.',
  profileStalls: 'Записывать зависания Host',
  profileStallsHint: 'Непрерывно профилирует главный поток Host и сохраняет как запись CPU-профиль, охватывающий каждое зависание. Указанные ниже пределы действуют, только пока этот параметр включён; при отключении уже сохранённые записи удаляются.',
  stallThreshold: 'Порог зависания (мс)',
  stallThresholdHint: 'Главный поток Host считается зависшим, если не отвечает дольше этого времени.',
  stallHeartbeat: 'Интервал контрольного сигнала (мс)',
  stallHeartbeatHint: 'Как часто главный поток Host проверяется на зависание. Значение должно быть меньше порога зависания; чем меньше интервал, тем точнее измеряется длительность зависания.',
  stallWindow: 'Окно профиля (мс)',
  stallWindowHint: 'Пока зависаний нет, профиль перезапускается по истечении этого времени, поэтому запись содержит не более примерно такого промежутка перед своим зависанием.',
  stallMaxCapture: 'Записывать продолжающиеся зависания через (мс)',
  stallMaxCaptureHint: 'Обычно зависание записывается, когда оно заканчивается. Если по истечении этого времени оно всё ещё продолжается, запись делается в этот момент, не дожидаясь его окончания.',
  maxStallProfiles: 'Сохраняемые записи',
  maxStallProfilesHint: 'Сколько записей хранит инспектор, не более {max}; при уменьшении удаляются самые старые записи.',
  invalidDuration: 'Введите целое число миллисекунд не меньше 1 или оставьте поле пустым, чтобы использовать значение по умолчанию.',
  invalidMaxProfiles: 'Введите целое число от 1 до {max} или оставьте поле пустым, чтобы использовать значение по умолчанию.',
  overridden: 'Переопределено',
  reset: 'Сбросить настройки по умолчанию',
  readOnly: 'В этом развертывании параметры сохраняются только для чтения.',
  unavailable: 'Этот плагин не загружен, поэтому его невозможно настроить прямо сейчас.',
  save: 'Сохранить',
  saving: 'Сохранение…',
  saveFailed: 'Развертывание не приняло эти значения; их оставили вам на исправление.',
} satisfies Record<keyof typeof en, string>
