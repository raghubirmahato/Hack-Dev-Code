/** Copy of the Select Workspace Directory dialog. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'directory-browser'

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Select Workspace Directory dialog copy. */
    'directory-browser': DirectoryBrowserLocaleKey
  }
}
/** Every key the dialog translates. */
export type DirectoryBrowserLocaleKey = keyof typeof en

/** English dictionary. */
export const en: Record<DirectoryBrowserLocaleKey, string> = {
  'browser.title': 'Select Workspace Directory',
  'browser.home': 'Home',
  'browser.newFolder': 'New folder',
  'browser.folderName': 'Folder name',
  'browser.createIn': 'New folder in "{name}"',
  'browser.untitledFolder': 'Untitled folder',
  'browser.create': 'Create',
  'browser.cancel': 'Cancel',
  'browser.open': 'Open',
  'browser.editPath': 'Edit path',
  'browser.loading': 'Loading…',
  'browser.truncated': 'Too many folders to list; only the beginning is shown.',
  'browser.showHidden': 'Show hidden files',
}

/** Japanese dictionary. */
export const ja: Record<DirectoryBrowserLocaleKey, string> = {
  'browser.title': 'ワークスペースディレクトリを選択',
  'browser.home': 'ホーム',
  'browser.newFolder': '新しいフォルダ',
  'browser.folderName': 'フォルダ名',
  'browser.createIn': '「{name}」内に新しいフォルダ',
  'browser.untitledFolder': '名称未設定フォルダ',
  'browser.create': '作成',
  'browser.cancel': 'キャンセル',
  'browser.open': '開く',
  'browser.editPath': 'パスを編集',
  'browser.loading': '読み込み中…',
  'browser.truncated': 'フォルダが多すぎて一覧表示できません。先頭のみ表示しています。',
  'browser.showHidden': '隠しファイルを表示',
}
/** French dictionary. */
export const fr: Record<DirectoryBrowserLocaleKey, string> = {
  'browser.title': 'Choisir le dossier de travail',
  'browser.home': 'Dossier personnel',
  'browser.newFolder': 'Nouveau dossier',
  'browser.folderName': 'Nom du dossier',
  'browser.createIn': 'Nouveau dossier dans « {name} »',
  'browser.untitledFolder': 'Dossier sans titre',
  'browser.create': 'Créer',
  'browser.cancel': 'Annuler',
  'browser.open': 'Ouvrir',
  'browser.editPath': 'Modifier le chemin',
  'browser.loading': 'Chargement…',
  'browser.truncated': 'Trop de dossiers à afficher ; seul le début est affiché.',
  'browser.showHidden': 'Afficher les fichiers cachés',
}
/** Russian dictionary. */
export const ru: Record<DirectoryBrowserLocaleKey, string> = {
  'browser.title': 'Выбрать рабочую папку',
  'browser.home': 'Домашняя папка',
  'browser.newFolder': 'Новая папка',
  'browser.folderName': 'Имя папки',
  'browser.createIn': 'Новая папка в «{name}»',
  'browser.untitledFolder': 'Папка без названия',
  'browser.create': 'Создать',
  'browser.cancel': 'Отмена',
  'browser.open': 'Открыть',
  'browser.editPath': 'Изменить путь',
  'browser.loading': 'Загрузка…',
  'browser.truncated': 'Папок слишком много; показана только начальная часть списка.',
  'browser.showHidden': 'Показать скрытые файлы',
}
