
/** The feedback namespace key union. */
export type MessageFeedbackKey = keyof typeof en

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The feedback surface's copy: the message controls, the dialog, and the acknowledgement. */
    feedback: MessageFeedbackKey
  }
}

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'action.like': 'Good response',
  'action.likeActive': 'Remove rating',
  'action.dislike': 'Bad response',
  'action.dislikeActive': 'Remove rating',
  'dialog.title': 'Submit feedback',
  'dialog.categories': 'Feedback category',
  'dialog.detail': 'Feedback details',
  'dialog.hint': 'Add details to help us improve. Your submission will include the current conversation log.',
  'category.task-result': 'Task result',
  'category.instruction-following': 'Instruction understanding and following',
  'category.product-interaction': 'Product features and interaction',
  'category.service-stability': 'Stability and speed',
  'category.resource-cost': 'Resource usage and cost',
  'category.security-privacy-permission': 'Security, privacy, and permissions',
  'category.other': 'Other',
  'toast.recorded': 'Thanks for your feedback',
  'error.conflict': 'This feedback changed elsewhere; the latest state is shown',
  'error.generic': 'Could not save feedback',
  'error.noteTooLarge': 'The description is too long; shorten it and submit again',
} satisfies Record<MessageFeedbackKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'action.like': '良い回答',
  'action.likeActive': '評価を取り消す',
  'action.dislike': '悪い回答',
  'action.dislikeActive': '評価を取り消す',
  'dialog.title': 'フィードバックを送信',
  'dialog.categories': 'フィードバックのカテゴリ',
  'dialog.detail': 'フィードバックの詳細',
  'dialog.hint': '改善のため詳細を追加してください。現在の会話ログが送信内容に含まれます。',
  'category.task-result': 'タスク結果',
  'category.instruction-following': '指示の理解と遵守',
  'category.product-interaction': '製品機能と操作',
  'category.service-stability': '安定性と速度',
  'category.resource-cost': 'リソース使用量とコスト',
  'category.security-privacy-permission': 'セキュリティ、プライバシー、権限',
  'category.other': 'その他',
  'toast.recorded': 'フィードバックありがとうございます',
  'error.conflict': 'このフィードバックは別の場所で変更されました。最新の状態を表示しています',
  'error.generic': 'フィードバックを保存できませんでした',
  'error.noteTooLarge': '説明が長すぎます。短くして再送信してください',
} satisfies Record<keyof typeof en, string>
/** French dictionary, checked against the English keys. */
export const fr = {
  'action.like': 'Bonne réponse',
  'action.likeActive': 'Supprimer la note',
  'action.dislike': 'Mauvaise réponse',
  'action.dislikeActive': 'Supprimer la note',
  'dialog.title': 'Soumettre des commentaires',
  'dialog.categories': 'Catégorie de commentaires',
  'dialog.detail': 'Détails des commentaires',
  'dialog.hint': 'Ajoutez des détails pour nous aider à nous améliorer. Votre soumission inclura le journal de conversation actuel.',
  'category.task-result': 'Résultat de la tâche',
  'category.instruction-following': 'Compréhension et suivi des instructions',
  'category.product-interaction': 'Caractéristiques du produit et interaction',
  'category.service-stability': 'Stabilité et vitesse',
  'category.resource-cost': 'Utilisation et coût des ressources',
  'category.security-privacy-permission': 'Sécurité, confidentialité et autorisations',
  'category.other': 'Autre',
  'toast.recorded': 'Merci pour vos commentaires',
  'error.conflict': 'Cette rétroaction a changé ailleurs ; le dernier état est affiché',
  'error.generic': "Impossible d'enregistrer les commentaires",
  'error.noteTooLarge': 'La description est trop longue ; raccourcissez-le et soumettez-le à nouveau',
} satisfies Record<keyof typeof en, string>
/** Russian dictionary, checked against the English keys. */
export const ru = {
  'action.like': 'Хороший ответ',
  'action.likeActive': 'Удалить оценку',
  'action.dislike': 'Плохой ответ',
  'action.dislikeActive': 'Удалить оценку',
  'dialog.title': 'Отправить отзыв',
  'dialog.categories': 'Категория обратной связи',
  'dialog.detail': 'Подробности обратной связи',
  'dialog.hint': 'Добавьте детали, чтобы помочь нам стать лучше. Ваше сообщение будет включать текущий журнал разговоров.',
  'category.task-result': 'Результат задачи',
  'category.instruction-following': 'Понимание и следование инструкциям',
  'category.product-interaction': 'Особенности продукта и взаимодействие',
  'category.service-stability': 'Стабильность и скорость',
  'category.resource-cost': 'Использование ресурсов и стоимость',
  'category.security-privacy-permission': 'Безопасность, конфиденциальность и разрешения',
  'category.other': 'Другое',
  'toast.recorded': 'Спасибо за ваш отзыв',
  'error.conflict': 'Этот отзыв изменился в другом месте; отображается последнее состояние',
  'error.generic': 'Не удалось сохранить отзыв',
  'error.noteTooLarge': 'Описание слишком длинное; сократите его и отправьте снова',
} satisfies Record<keyof typeof en, string>
