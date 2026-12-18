/** Locale-owned copy for experimental read-aloud. */
import type {} from '@hackdevcode/dsh-client-ui-slots/client'

/** Dictionary namespace for every read-aloud control. */
export const NS = 'read-aloud'
/** Every dictionary key. */
export type ReadAloudKey = keyof typeof en

/** English dictionary with the same complete key set. */
export const en: Record<ReadAloudKey, string> = {
  'read': 'Read aloud',
  'stop': 'Stop reading',
  'notice.no-text': 'This reply has no text to read aloud',
  'notice.failed': 'Reading was interrupted. Select Read aloud again to continue',
  'notice.rate-limited': 'Too many speech synthesis requests. Select Read aloud again in a moment to continue',
  'notice.service-unavailable': 'Speech synthesis is unavailable right now. Select Read aloud again in a moment to continue',
  'notice.timeout': 'Speech synthesis timed out. Select Read aloud again to continue',
  'notice.service-error': 'Speech synthesis failed. Select Read aloud again to continue',
  'notice.sign-in-required': 'Reading aloud requires a DeepSeek account sign-in or an API key',
  'notice.api-key-invalid': 'The DeepSeek API key is invalid. Replace it in model settings',
  'notice.quota-exceeded': 'Your DeepSeek balance is too low to continue reading',
  'notice.text-rejected': 'This content cannot be read aloud',
  'settings.signInRequired': 'Sign in to DeepSeek or configure an API key to show the Read aloud button under replies',
  'settings.signIn': 'Sign in to DeepSeek',
  'settings.unavailable': 'Speech synthesis is not ready, so replies cannot be read aloud yet',
  'settings.billing': 'Reading aloud uses DeepSeek cloud speech synthesis, billed per submitted character to your DeepSeek account or API key. A reply is submitted one segment at a time, and stopping a reading submits no further segments.',
  'settings.languages': 'Reading supports Mandarin, Cantonese, English, Japanese, Korean, Malay, Arabic, Indonesian, Thai, and Vietnamese. The language is detected from the text of the reply.',
  'settings.guide': 'Speech synthesis guide',
  'settings.guideUrl': 'https://api-docs.deepseek.com/guides/tts',
  'settings.voice': 'Voice',
  'settings.sample': 'Listen',
  'settings.sampleStop': 'Stop',
  'settings.sampleLanguage': 'en',
  'settings.voiceFailed': 'The voice was not saved. Try again in a moment',
  'voice.stella': 'Stella (female)',
  'voice.tide': 'Tide (male)',
  'sample.unavailable': 'The sample could not be played. Speech synthesis is unavailable right now',
  'sample.credential': 'The sample could not be played. Check your DeepSeek sign-in, API key, or balance',
}

declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Experimental read-aloud control, notices, and bundle details. */
    'read-aloud': ReadAloudKey
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'read': '読み上げ',
  'stop': '読み上げを停止',
  'notice.no-text': 'この返信には読み上げできるテキストがありません',
  'notice.failed': '読み上げが中断されました。もう一度読み上げボタンを押すと続きから再開します',
  'notice.rate-limited': '音声合成のリクエストが多すぎます。しばらくしてからもう一度読み上げボタンを押すと続きから再開します',
  'notice.service-unavailable': '音声合成サービスは現在利用できません。しばらくしてからもう一度読み上げボタンを押すと続きから再開します',
  'notice.timeout': '音声合成がタイムアウトしました。もう一度読み上げボタンを押すと続きから再開します',
  'notice.service-error': '音声合成でエラーが発生しました。もう一度読み上げボタンを押すと続きから再開します',
  'notice.sign-in-required': '読み上げには DeepSeek アカウントへのサインインまたは API Key が必要です',
  'notice.api-key-invalid': 'DeepSeek API Key が無効です。モデル設定で変更してください',
  'notice.quota-exceeded': 'DeepSeek アカウントの残高が不足しているため、読み上げを続けられません',
  'notice.text-rejected': 'この内容は読み上げできません',
  'settings.signInRequired': 'DeepSeek にサインインするか API Key を設定すると、返信の下に読み上げボタンが表示されます',
  'settings.signIn': 'DeepSeek にサインイン',
  'settings.unavailable': '音声合成サービスの準備ができていないため、まだ読み上げできません',
  'settings.billing': '読み上げは DeepSeek のクラウド音声合成を使用し、送信した文字数に応じて DeepSeek アカウントまたは API Key に課金されます。返信は区間ごとに送信され、読み上げを停止すると以降の区間は送信されません。',
  'settings.languages': '読み上げは標準中国語、広東語、英語、日本語、韓国語、マレー語、アラビア語、インドネシア語、タイ語、ベトナム語に対応し、言語は返信の文章から自動で判別されます。',
  'settings.guide': '音声合成ガイド',
  'settings.guideUrl': 'https://api-docs.deepseek.com/guides/tts',
  'settings.voice': '音声',
  'settings.sample': '試聴',
  'settings.sampleStop': '試聴を停止',
  'settings.sampleLanguage': 'ja',
  'settings.voiceFailed': '音声を保存できませんでした。しばらくしてからもう一度お試しください',
  'voice.stella': 'Stella（女性）',
  'voice.tide': 'Tide（男性）',
  'sample.unavailable': '試聴できませんでした。音声合成サービスは現在利用できません',
  'sample.credential': '試聴できませんでした。DeepSeek のサインイン、API Key、残高を確認してください',
} satisfies Record<keyof typeof en, string>
/** French copy, checked against the English keys. */
export const fr = {
  'read': 'Lire à voix haute',
  'stop': 'Arrêter la lecture',
  'notice.no-text': 'Cette réponse ne contient aucun texte à lire à voix haute',
  'notice.failed': 'La lecture a été interrompue. Sélectionnez de nouveau Lire à voix haute pour continuer',
  'notice.rate-limited': 'Trop de demandes de synthèse vocale. Sélectionnez de nouveau Lire à voix haute dans un instant pour continuer',
  'notice.service-unavailable': 'La synthèse vocale est indisponible pour le moment. Sélectionnez de nouveau Lire à voix haute dans un instant pour continuer',
  'notice.timeout': 'La synthèse vocale a expiré. Sélectionnez de nouveau Lire à voix haute pour continuer',
  'notice.service-error': 'La synthèse vocale a échoué. Sélectionnez de nouveau Lire à voix haute pour continuer',
  'notice.sign-in-required': 'La lecture à voix haute nécessite une connexion à un compte DeepSeek ou une API Key',
  'notice.api-key-invalid': 'La DeepSeek API Key est invalide. Remplacez-la dans les paramètres des modèles',
  'notice.quota-exceeded': 'Le solde DeepSeek est insuffisant pour poursuivre la lecture',
  'notice.text-rejected': 'Ce contenu ne peut pas être lu à voix haute',
  'settings.signInRequired': 'Connectez-vous à DeepSeek ou configurez une API Key pour afficher le bouton Lire à voix haute sous les réponses',
  'settings.signIn': 'Se connecter à DeepSeek',
  'settings.unavailable': 'La synthèse vocale n’est pas prête : les réponses ne peuvent pas encore être lues à voix haute',
  'settings.billing': 'La lecture à voix haute utilise la synthèse vocale cloud de DeepSeek, facturée par caractère envoyé à votre compte DeepSeek ou à votre API Key. La réponse est envoyée segment par segment, et l’arrêt de la lecture n’envoie aucun autre segment.',
  'settings.languages': 'La lecture prend en charge le mandarin, le cantonais, l’anglais, le japonais, le coréen, le malais, l’arabe, l’indonésien, le thaï et le vietnamien. La langue est détectée à partir du texte de la réponse.',
  'settings.guide': 'Guide de la synthèse vocale',
  'settings.guideUrl': 'https://api-docs.deepseek.com/guides/tts',
  'settings.voice': 'Voix',
  'settings.sample': 'Écouter',
  'settings.sampleStop': 'Arrêter',
  'settings.sampleLanguage': 'en',
  'settings.voiceFailed': 'La voix n’a pas été enregistrée. Réessayez dans un instant',
  'voice.stella': 'Stella (féminine)',
  'voice.tide': 'Tide (masculine)',
  'sample.unavailable': 'Impossible de lire l’extrait. La synthèse vocale est indisponible pour le moment',
  'sample.credential': 'Impossible de lire l’extrait. Vérifiez votre connexion à DeepSeek, votre API Key ou votre solde',
} satisfies Record<keyof typeof en, string>
/** Russian copy, checked against the English keys. */
export const ru = {
  'read': 'Прочитать вслух',
  'stop': 'Остановить чтение',
  'notice.no-text': 'В этом ответе нет текста для чтения вслух',
  'notice.failed': 'Чтение прервано. Нажмите «Прочитать вслух» ещё раз, чтобы продолжить',
  'notice.rate-limited': 'Слишком много запросов на синтез речи. Чуть позже нажмите «Прочитать вслух» ещё раз, чтобы продолжить',
  'notice.service-unavailable': 'Синтез речи сейчас недоступен. Чуть позже нажмите «Прочитать вслух» ещё раз, чтобы продолжить',
  'notice.timeout': 'Время ожидания синтеза речи истекло. Нажмите «Прочитать вслух» ещё раз, чтобы продолжить',
  'notice.service-error': 'Ошибка синтеза речи. Нажмите «Прочитать вслух» ещё раз, чтобы продолжить',
  'notice.sign-in-required': 'Для чтения вслух нужен вход в аккаунт DeepSeek или API Key',
  'notice.api-key-invalid': 'DeepSeek API Key недействителен. Замените его в настройках моделей',
  'notice.quota-exceeded': 'На балансе DeepSeek недостаточно средств, чтобы продолжить чтение',
  'notice.text-rejected': 'Это содержимое нельзя прочитать вслух',
  'settings.signInRequired': 'Войдите в DeepSeek или настройте API Key, чтобы под ответами появилась кнопка «Прочитать вслух»',
  'settings.signIn': 'Войти в DeepSeek',
  'settings.unavailable': 'Синтез речи не готов, поэтому ответы пока нельзя прочитать вслух',
  'settings.billing': 'Чтение вслух использует облачный синтез речи DeepSeek и оплачивается за каждый отправленный символ с аккаунта DeepSeek или по API Key. Ответ отправляется по сегментам, и после остановки чтения следующие сегменты не отправляются.',
  'settings.languages': 'Чтение поддерживает путунхуа, кантонский, английский, японский, корейский, малайский, арабский, индонезийский, тайский и вьетнамский языки. Язык определяется по тексту ответа.',
  'settings.guide': 'Руководство по синтезу речи',
  'settings.guideUrl': 'https://api-docs.deepseek.com/guides/tts',
  'settings.voice': 'Голос',
  'settings.sample': 'Прослушать',
  'settings.sampleStop': 'Остановить',
  'settings.sampleLanguage': 'en',
  'settings.voiceFailed': 'Голос не сохранён. Повторите попытку чуть позже',
  'voice.stella': 'Stella (женский)',
  'voice.tide': 'Tide (мужской)',
  'sample.unavailable': 'Не удалось воспроизвести образец. Синтез речи сейчас недоступен',
  'sample.credential': 'Не удалось воспроизвести образец. Проверьте вход в DeepSeek, API Key или баланс',
} satisfies Record<keyof typeof en, string>
