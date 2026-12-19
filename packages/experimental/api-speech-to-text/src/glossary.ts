/** Deterministic normalization for high-confidence speech-recognition variants of canonical technical terms. */

/** Latin-script spellings and split forms commonly produced for GitHub by speech recognizers. */
const GITHUB_LATIN = new RegExp(
  '(?<![_-])\\b(?:github|git(?:[ \\t]+|\\s*[-\\u2013\\u2014]+\\s*)hub|git[ \\t]+hab|get(?:[ \\t]+|\\s*[-\\u2013\\u2014]+\\s*)hub|geet[ \\t]+hub|githab|githup|githib|gitub|gihub)\\b(?![_-])',
  'giu',
)

/** Devanagari spellings for GitHub in Hindi and Nepali dictation, with an optional virama, space, or short u. */
const GITHUB_DEVANAGARI_FORMS = [
  '\u0917\u093f\u091f\u094d?[ \t]*\u0939\u0941?\u092c',
  '\u0917\u0940\u091f\u094d?[ \t]*\u0939\u0941?\u092c',
  '\u0917\u093f[\u091f\u0924\u0925\u0920]\u092c',
  '\u0917\u0940[\u091f\u0924\u0925\u0920]\u092c',
]
const GITHUB_DEVANAGARI = new RegExp(`(?:${GITHUB_DEVANAGARI_FORMS.join('|')})`, 'gu')

/**
 * Spellings recognizers produce for the product name Hack Dev Code: "hack tape code", "hack deb code", "hackdev
 * code" and the Devanagari forms of Hindi and Nepali speech (\u0939\u0948\u0915 \u0921\u0947\u0935 \u0915\u094b\u0921 and
 * its \u0921\u0947\u092c / \u091f\u0947\u092a variants).
 */
const HACK_DEV_CODE_LATIN = /(?<![._-])\bhack[ \t]*(?:dev|deb|death|tape|tap|daf|def|dave)[ \t]+code\b(?![._-])/giu
const HACK_DEV_CODE_DEVANAGARI
  = /\u0939\u0948\u0915[ \t]*(?:\u0921\u0947\u0935|\u0921\u0947\u092c|\u091f\u0947\u092a)[ \t]*\u0915\u094b\u0921/gu

/**
 * Ordered technical-term rewrites. Each pattern ignores hyphen/underscore/dot
 * identifiers at its edges so dictated code names such as `deepseek-v4.1-flash`
 * or `typescript-eslint` stay intact.
 */
const CANONICAL_TERM_REWRITES: readonly (readonly [RegExp, string])[] = [
  [/(?<![._-])\bgit[ \t]*lab\b(?![._-])/giu, 'GitLab'],
  [/(?<![._-])\bvisual[ \t]+studio[ \t]+code\b(?![._-])/giu, 'Visual Studio Code'],
  [/(?<![._-])\bv[ \t]+s[ \t]+code\b(?![._-])/giu, 'VS Code'],
  [/(?<![._-])\bvs[ \t]+code\b(?![._-])/giu, 'VS Code'],
  [/(?<![._-])\bpower[ \t]*shell\b(?![._-])/giu, 'PowerShell'],
  [/(?<![._-])\btype[ \t]*script\b(?![._-])/giu, 'TypeScript'],
  [/(?<![._-])\bjava[ \t]*script\b(?![._-])/giu, 'JavaScript'],
  [/(?<![._-])\bnode[ \t]*(?:dot[ \t]+js|\.js|js)\b(?![._-])/giu, 'Node.js'],
  [/(?<![._-])\bchat[ \t]*gpt\b(?![._-])/giu, 'ChatGPT'],
  [/(?<![._-])\bdeep[ \t]*seek\b(?![._-])/giu, 'DeepSeek'],
  [/(?<![._-])\bopen[ \t]*ai\b(?![._-])/giu, 'OpenAI'],
  [/(?<![._-])\bmongo[ \t]*db\b(?![._-])/giu, 'MongoDB'],
  [/(?<![._-])\bgraph[ \t]*ql\b(?![._-])/giu, 'GraphQL'],
  [/(?<![._-])\b(?:kube(?:[ \t]*(?:ctl|cuttle|cuddle)|[ \t]+control)|cube[ \t]+control)\b(?![._-])/giu, 'kubectl'],
  [/(?<![._-])\bp[ \t]+n[ \t]+p[ \t]+m\b(?![._-])/giu, 'pnpm'],
  [/(?<![._-])\bn[ \t]+p[ \t]+m\b(?![._-])/giu, 'npm'],
  [/\bpnpm\b/giu, 'pnpm'],
  [/\bnpm\b/giu, 'npm'],
  [/\bGitHub[ \t]+actions\b/giu, 'GitHub Actions'],
]

/**
 * Replace high-confidence speech-recognition variants of canonical technical terms while preserving the rest of the text.
 * Runs for raw, live-phrase, and post-clean-up transcripts so misrecognition of names such as Hack Dev Code, GitHub,
 * GitLab, VS Code,
 * PowerShell, TypeScript, JavaScript, Node.js, OpenAI, ChatGPT, DeepSeek, MongoDB, GraphQL, kubectl, npm, and pnpm
 * is fixed even when dictation clean-up is disabled or no chat model is configured.
 * @param text - recognized transcript text.
 * @returns text with canonical spellings, preserving code identifiers at hyphens, underscores, and dots.
 */
export function canonicalizeDictationTerms(text: string): string {
  let normalized = text
    .replace(GITHUB_LATIN, 'GitHub')
    .replace(GITHUB_DEVANAGARI, 'GitHub')
    .replace(HACK_DEV_CODE_LATIN, 'Hack Dev Code')
    .replace(HACK_DEV_CODE_DEVANAGARI, 'Hack Dev Code')
  for (const [pattern, replacement] of CANONICAL_TERM_REWRITES) {
    normalized = normalized.replace(pattern, replacement)
  }
  return normalized
}

/** Shortest word part a vocabulary spelling may match on its own, so short words such as "go" are left alone. */
const MIN_VOCABULARY_PART_LETTERS = 3

/**
 * Split a vocabulary term into the words it is spoken as: at spaces, underscores, hyphens and dots, and where a
 * lowercase letter meets an uppercase one, so `HackDev` is heard as "hack dev" and `hackdev_swarm` as "hackdev swarm".
 * @param term - one personal vocabulary entry.
 * @returns its spoken word parts, empty for a term with no letters or digits.
 */
function vocabularyParts(term: string): string[] {
  return term
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[\s_.-]+/u)
    .filter(part => /[\p{L}\p{N}]/u.test(part))
}

/**
 * Write the person's own vocabulary with its exact spelling wherever the transcript has the same words with other
 * casing, spacing or joining, such as "git hub" for `GitHub` or "hackdev swarm" for `hackdev_swarm`. Whisper in the
 * bundled sherpa-onnx build accepts its `initial_prompt` stream option but does not use it, so this is what makes the
 * vocabulary list change what is written. Only whole words match, longer terms first, and code identifiers joined by
 * hyphens, underscores or dots are left as they are; a term whose only word is shorter than three letters is skipped.
 * @param text - recognized transcript text.
 * @param vocabulary - normalized personal vocabulary list.
 * @returns text with each vocabulary term spelled as the person wrote it.
 */
export function applyVocabularySpellings(text: string, vocabulary: readonly string[]): string {
  const terms = vocabulary
    .map(term => ({ term, parts: vocabularyParts(term) }))
    .filter(({ parts }) => parts.length > 1 || (parts[0]?.length ?? 0) >= MIN_VOCABULARY_PART_LETTERS)
    .sort((left, right) => right.parts.length - left.parts.length || right.term.length - left.term.length)
  if (terms.length === 0) return text
  // One pass over the text with the longer terms first, so a span written as `Hack Dev Code` is not then rewritten by a
  // shorter term such as `HackDev`.
  const alternatives = terms.map(({ parts }) => `(${parts.map(part => part.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')).join('[ \\t_-]*')})`)
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_.-])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'giu')
  return text.replace(pattern, (match: string, ...groups: unknown[]) => {
    const index = groups.findIndex(group => typeof group === 'string')
    return terms[index]?.term ?? match
  })
}
