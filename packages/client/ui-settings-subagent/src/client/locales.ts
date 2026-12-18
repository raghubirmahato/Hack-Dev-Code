/** Locale bundles for the Subagent settings page. */

import type { SettingsFormLabels } from '@hackdevcode/dsh-client-ui-primitives/client'

/** Locale keys the page renders. */
export type SubagentSettingsLocaleKey =
  | 'overridden' | 'reset' | 'readOnly' | 'unavailable'
  | 'save' | 'saving' | 'saveFailed'
  | 'subagentTitle' | 'subagentDescription' | 'subagentLimitsTitle'
  | 'subagentMaxDepth'
  | 'subagentDepthHelpLabel' | 'subagentDepthHelp'
  | 'subagentDepthZero' | 'subagentDepthOne' | 'subagentDepthOverride'
  | 'subagentMaxActive'
  | 'subagentCapacityHelpLabel' | 'subagentCapacityHelp'
  | 'subagentDepthInvalid'
  | 'subagentCapacityInvalid'
  | 'subagentModelSelectionTitle'
  | 'subagentDefaultModel' | 'subagentDefaultModelInherit' | 'subagentDefaultModelHint'
  | 'subagentModelSelectionToggle' | 'subagentModelSelectionChoose' | 'subagentModelSelectionAllowed'
  | 'subagentModelSelectionLoading' | 'subagentModelSelectionLoadFailed' | 'subagentModelSelectionRetry'
  | 'subagentModelSelectionPartial' | 'subagentModelSelectionUnavailable'
  | 'subagentModelSelectionUnavailableGroup' | 'subagentModelSelectionEmpty'
  | 'subagentModelSelectionRequired' | 'subagentModelSelectionConflict' | 'subagentModelSelectionOff'

/** English copy. */
export const en: Record<SubagentSettingsLocaleKey, string> = {
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
  subagentTitle: 'Subagent',
  subagentDescription: 'Set Subagent recursion depth, count, and models.',
  subagentLimitsTitle: 'Limits',
  subagentMaxDepth: 'Maximum recursion depth',
  subagentDepthHelpLabel: 'About maximum recursion depth',
  subagentDepthHelp: 'Limits how many levels of Subagents an Agent can create.',
  subagentDepthZero: 'Disable Subagents',
  subagentDepthOne: 'Only the main Agent can create Subagents',
  subagentDepthOverride: 'If a tool defines its own maximum recursion depth, that setting takes precedence.',
  subagentMaxActive: 'Subagent parallelism limit',
  subagentCapacityHelpLabel: 'About the Subagent parallelism limit',
  subagentCapacityHelp: 'Total live Subagents under the same main Agent, across all recursion levels. The main Agent is excluded. New start requests are rejected when the limit is reached.',
  subagentDepthInvalid: 'Enter a whole number of 0 or more.',
  subagentCapacityInvalid: 'Enter a whole number of 1 or more.',
  subagentModelSelectionTitle: 'Model selection',
  subagentDefaultModel: 'Default Subagent model',
  subagentDefaultModelInherit: 'Same as parent agent',
  subagentDefaultModelHint: 'Used when an agent starts a Subagent without choosing a model. A delegation tool with its own configured model keeps that model.',
  subagentModelSelectionToggle: 'Allow agents to choose models for Subagents',
  subagentModelSelectionChoose: 'When enabled, agents can choose a provider, model, and reasoning effort for each Subagent from the authorized models below. Changes apply immediately to every session.',
  subagentModelSelectionAllowed: 'Models agents may choose',
  subagentModelSelectionLoading: 'Loading models…',
  subagentModelSelectionLoadFailed: 'Models could not be loaded.',
  subagentModelSelectionRetry: 'Retry',
  subagentModelSelectionPartial: 'Some model providers could not be loaded; saved choices remain removable.',
  subagentModelSelectionUnavailable: 'Currently unavailable',
  subagentModelSelectionUnavailableGroup: 'Saved but currently unavailable',
  subagentModelSelectionEmpty: 'No model provider currently advertises a model.',
  subagentModelSelectionRequired: 'Select at least one model before saving.',
  subagentModelSelectionConflict: 'Settings changed elsewhere. Discard your draft and try again.',
  subagentModelSelectionOff: 'Subagents use configured defaults or inherit the parent agent\'s model. Saved model choices are retained.',
}
/**
 * The form frame's copy, read from this page's dictionary.
 * @param t - the page's locale reader.
 * @returns the labels the shared settings form renders.
 */
export function formLabels(t: (key: SubagentSettingsLocaleKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'overridden': '上書き済み',
  'reset': 'デフォルトに戻す',
  'readOnly': 'このデプロイメントでは設定は読み取り専用で保存されます。',
  'unavailable': 'このプラグインは読み込まれていないため、現在は設定できません。',
  'save': '保存',
  'saving': '保存中…',
  'saveFailed': 'デプロイメントがこれらの値を受け付けませんでした。修正のため残されています。',
  'subagentTitle': 'サブエージェント',
  'subagentDescription': 'サブエージェントの再帰深度、数、モデルを設定します。',
  'subagentLimitsTitle': '制限',
  'subagentMaxDepth': '最大再帰深度',
  'subagentDepthHelpLabel': '最大再帰深度について',
  'subagentDepthHelp': 'エージェントが作成できるサブエージェントの階層数を制限します。',
  'subagentDepthZero': 'サブエージェントを無効化',
  'subagentDepthOne': 'メインエージェントのみサブエージェントを作成可能',
  'subagentDepthOverride': 'ツールが独自の最大再帰深度を定義している場合、その設定が優先されます。',
  'subagentMaxActive': 'サブエージェントの並列数制限',
  'subagentCapacityHelpLabel': 'サブエージェントの並列数制限について',
  'subagentCapacityHelp': '同じメインエージェント配下の全再帰階層にわたる、稼働中のサブエージェントの合計数です。メインエージェントは含まれません。上限に達すると新しい開始リクエストは拒否されます。',
  'subagentDepthInvalid': '0以上の整数を入力してください。',
  'subagentCapacityInvalid': '1以上の整数を入力してください。',
  'subagentModelSelectionTitle': 'モデル選択',
  'subagentDefaultModel': 'サブエージェントのデフォルトモデル',
  'subagentDefaultModelInherit': '親エージェントと同じ',
  'subagentDefaultModelHint': 'エージェントがモデルを指定せずにサブエージェントを開始するときに使用されます。独自のモデルが設定された委任ツールは、そのモデルを使い続けます。',
  'subagentModelSelectionToggle': 'エージェントによるサブエージェントのモデル選択を許可',
  'subagentModelSelectionChoose': '有効にすると、エージェントは以下の許可されたモデルからサブエージェントごとにプロバイダー、モデル、推論強度を選択できます。変更はすべてのセッションに直ちに適用されます。',
  'subagentModelSelectionAllowed': 'エージェントが選択可能なモデル',
  'subagentModelSelectionLoading': 'モデルを読み込み中…',
  'subagentModelSelectionLoadFailed': 'モデルを読み込めませんでした。',
  'subagentModelSelectionRetry': '再試行',
  'subagentModelSelectionPartial': '一部のモデルプロバイダーを読み込めませんでした。保存済みの選択肢は引き続き削除できます。',
  'subagentModelSelectionUnavailable': '現在利用不可',
  'subagentModelSelectionUnavailableGroup': '保存済みだが現在利用不可',
  'subagentModelSelectionEmpty': '現在、モデルを公開しているモデルプロバイダーはありません。',
  'subagentModelSelectionRequired': '保存する前に少なくとも1つのモデルを選択してください。',
  'subagentModelSelectionConflict': '設定が別の場所で変更されました。下書きを破棄して再試行してください。',
  'subagentModelSelectionOff': 'サブエージェントは設定済みのデフォルトを使用するか、親エージェントのモデルを継承します。保存済みのモデル選択は保持されます。',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  overridden: 'Remplacé',
  reset: 'Réinitialiser aux valeurs par défaut',
  readOnly: 'Ce déploiement stocke les paramètres en lecture seule.',
  unavailable: "Ce plugin n'est pas chargé, il ne peut donc pas être configuré pour le moment.",
  save: 'Enregistrer',
  saving: 'Sauvegarde…',
  saveFailed: "Le déploiement n'a pas accepté ces valeurs ; ils vous ont été laissés à corriger.",
  subagentTitle: 'Sous-agent',
  subagentDescription: 'Définissez la profondeur, le nombre et les modèles de récursion du sous-agent.',
  subagentLimitsTitle: 'Limites',
  subagentMaxDepth: 'Profondeur de récursion maximale',
  subagentDepthHelpLabel: 'À propos de la profondeur de récursion maximale',
  subagentDepthHelp: "Limite le nombre de niveaux de sous-agents qu'un agent peut créer.",
  subagentDepthZero: 'Désactiver les sous-agents',
  subagentDepthOne: "Seul l'agent principal peut créer des sous-agents",
  subagentDepthOverride: 'Si un outil définit sa propre profondeur de récursion maximale, ce paramètre est prioritaire.',
  subagentMaxActive: 'Limite de parallélisme des sous-agents',
  subagentCapacityHelpLabel: 'À propos de la limite de parallélisme des sous-agents',
  subagentCapacityHelp: "Total des sous-agents actifs sous le même agent principal, à tous les niveaux de récursion. L'Agent principal est exclu. Les nouvelles demandes de démarrage sont rejetées lorsque la limite est atteinte.",
  subagentDepthInvalid: 'Entrez un nombre entier de 0 ou plus.',
  subagentCapacityInvalid: 'Entrez un nombre entier de 1 ou plus.',
  subagentModelSelectionTitle: 'Sélection du modèle',
  subagentDefaultModel: 'Modèle par défaut des sous-agents',
  subagentDefaultModelInherit: "Identique à l'agent parent",
  subagentDefaultModelHint: "Utilisé lorsqu'un agent démarre un sous-agent sans choisir de modèle. Un outil de délégation doté de son propre modèle configuré conserve ce modèle.",
  subagentModelSelectionToggle: 'Autoriser les agents à choisir des modèles pour les sous-agents',
  subagentModelSelectionChoose: "Lorsque cette option est activée, les agents peuvent choisir un fournisseur, un modèle et un effort de raisonnement pour chaque sous-agent parmi les modèles autorisés ci-dessous. Les modifications s'appliquent immédiatement à toutes les sessions.",
  subagentModelSelectionAllowed: 'Les agents modèles peuvent choisir',
  subagentModelSelectionLoading: 'Chargement des modèles…',
  subagentModelSelectionLoadFailed: "Les modèles n'ont pas pu être chargés.",
  subagentModelSelectionRetry: 'Réessayer',
  subagentModelSelectionPartial: "Certains fournisseurs de modèles n'ont pas pu être chargés ; les choix enregistrés restent amovibles.",
  subagentModelSelectionUnavailable: 'Actuellement indisponible',
  subagentModelSelectionUnavailableGroup: 'Enregistré mais actuellement indisponible',
  subagentModelSelectionEmpty: "Aucun fournisseur de modèles n'annonce actuellement un modèle.",
  subagentModelSelectionRequired: 'Sélectionnez au moins un modèle avant de sauvegarder.',
  subagentModelSelectionConflict: 'Paramètres modifiés ailleurs. Supprimez votre brouillon et réessayez.',
  subagentModelSelectionOff: "Les sous-agents utilisent les valeurs par défaut configurées ou héritent du modèle de l'agent parent. Les choix de modèles enregistrés sont conservés.",
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  overridden: 'Переопределено',
  reset: 'Сбросить настройки по умолчанию',
  readOnly: 'В этом развертывании параметры сохраняются только для чтения.',
  unavailable: 'Этот плагин не загружен, поэтому его невозможно настроить прямо сейчас.',
  save: 'Сохранить',
  saving: 'Сохранение…',
  saveFailed: 'Развертывание не приняло эти значения; их оставили вам на исправление.',
  subagentTitle: 'Субагент',
  subagentDescription: 'Установите глубину рекурсии субагента, количество и модели.',
  subagentLimitsTitle: 'Пределы',
  subagentMaxDepth: 'Максимальная глубина рекурсии',
  subagentDepthHelpLabel: 'О максимальной глубине рекурсии',
  subagentDepthHelp: 'Ограничивает количество уровней субагентов, которые может создать агент.',
  subagentDepthZero: 'Отключить субагенты',
  subagentDepthOne: 'Только главный агент может создавать субагентов.',
  subagentDepthOverride: 'Если инструмент определяет собственную максимальную глубину рекурсии, этот параметр имеет приоритет.',
  subagentMaxActive: 'Предел параллелизма субагентов',
  subagentCapacityHelpLabel: 'О пределе параллелизма субагентов',
  subagentCapacityHelp: 'Общее количество действующих субагентов под одним и тем же основным агентом на всех уровнях рекурсии. Главный Агент исключен. Новые запросы на запуск отклоняются при достижении предела.',
  subagentDepthInvalid: 'Введите целое число от 0 или более.',
  subagentCapacityInvalid: 'Введите целое число от 1 или более.',
  subagentModelSelectionTitle: 'Выбор модели',
  subagentDefaultModel: 'Модель субагента по умолчанию',
  subagentDefaultModelInherit: 'Как у родительского агента',
  subagentDefaultModelHint: 'Используется, когда агент запускает субагента, не выбрав модель. Инструмент делегирования с собственной настроенной моделью сохраняет эту модель.',
  subagentModelSelectionToggle: 'Разрешить агентам выбирать модели для субагентов',
  subagentModelSelectionChoose: 'Если этот параметр включен, агенты могут выбирать поставщика, модель и усилия по обоснованию для каждого субагента из авторизованных моделей, указанных ниже. Изменения сразу применяются ко всем сеансам.',
  subagentModelSelectionAllowed: 'Модели агенты могут выбирать',
  subagentModelSelectionLoading: 'Загрузка моделей…',
  subagentModelSelectionLoadFailed: 'Не удалось загрузить модели.',
  subagentModelSelectionRetry: 'Повторить',
  subagentModelSelectionPartial: 'Некоторые поставщики моделей не удалось загрузить; сохраненные варианты остаются съемными.',
  subagentModelSelectionUnavailable: 'В настоящее время недоступен',
  subagentModelSelectionUnavailableGroup: 'Сохранено, но сейчас недоступно',
  subagentModelSelectionEmpty: 'Ни один поставщик моделей в настоящее время не рекламирует модель.',
  subagentModelSelectionRequired: 'Прежде чем сохранить, выберите хотя бы одну модель.',
  subagentModelSelectionConflict: 'Настройки изменены в другом месте. Отмените черновик и повторите попытку.',
  subagentModelSelectionOff: 'Субагенты используют настроенные значения по умолчанию или наследуют модель родительского агента. Сохраненные варианты моделей сохраняются.',
} satisfies Record<keyof typeof en, string>
