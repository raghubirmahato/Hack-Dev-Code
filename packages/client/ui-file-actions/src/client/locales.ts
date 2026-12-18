
/** File-action dictionary keys. */
export type FileActionKey = keyof typeof en

/** en file-action labels. */
export const en = {
  'menu.finder': 'Show in Finder',
  'menu.reveal': 'Show in folder',
  'menu.saveAs': 'Save as…',
  'menu.copied': 'Copied',
  'menu.copyImage': 'Copy image',
  'menu.download': 'Download',
  'menu.saveFailed': 'Could not save. Check the source and destination, then retry.',
  'menu.copyFailed': 'Could not copy. Check that the content is available, then retry.',
  'menu.saved': 'Saved',
  'menu.downloadStarted': 'Download started',
  'menu.downloaded': 'Download complete',
  'path.revealError': 'Could not show the file location. Try again.',
} satisfies Record<FileActionKey, string>

/** ja file-action labels. */
export const ja = {
  'menu.finder': 'Finder に表示',
  'menu.reveal': 'フォルダーに表示',
  'menu.saveAs': '名前を付けて保存…',
  'menu.copied': 'コピーしました',
  'menu.copyImage': '画像をコピー',
  'menu.download': 'ダウンロード',
  'menu.saveFailed': '保存できません。元のファイルと保存先を確認して再試行してください。',
  'menu.copyFailed': 'コピーできません。内容を確認して再試行してください。',
  'menu.saved': '保存しました',
  'menu.downloadStarted': 'ダウンロードを開始しました',
  'menu.downloaded': 'ダウンロードしました',
  'path.revealError': 'ファイルの場所を表示できませんでした。もう一度お試しください。',
} satisfies Record<FileActionKey, string>
/** fr file-action labels. */
export const fr = {
  'menu.finder': 'Afficher dans le Finder',
  'menu.reveal': 'Afficher dans le dossier',
  'menu.saveAs': 'Enregistrer sous…',
  'menu.copied': 'Copié',
  'menu.copyImage': 'Copier l’image',
  'menu.download': 'Télécharger',
  'menu.saveFailed': 'Impossible d’enregistrer. Vérifiez la source et la destination, puis réessayez.',
  'menu.copyFailed': 'Impossible de copier. Vérifiez que le contenu est disponible, puis réessayez.',
  'menu.saved': 'Enregistré',
  'menu.downloadStarted': 'Téléchargement démarré',
  'menu.downloaded': 'Téléchargement terminé',
  'path.revealError': "Impossible d'afficher l'emplacement du fichier. Essayer à nouveau.",
} satisfies Record<FileActionKey, string>
/** ru file-action labels. */
export const ru = {
  'menu.finder': 'Показать в Finder',
  'menu.reveal': 'Показать в папке',
  'menu.saveAs': 'Сохранить как…',
  'menu.copied': 'Скопировано',
  'menu.copyImage': 'Копировать изображение',
  'menu.download': 'Скачать',
  'menu.saveFailed': 'Не удалось сохранить. Проверьте источник и место сохранения и повторите попытку.',
  'menu.copyFailed': 'Не удалось скопировать. Проверьте доступность содержимого и повторите попытку.',
  'menu.saved': 'Сохранено',
  'menu.downloadStarted': 'Скачивание началось',
  'menu.downloaded': 'Скачивание завершено',
  'path.revealError': 'Не удалось показать местоположение файла. Попробуйте еще раз.',
} satisfies Record<FileActionKey, string>
