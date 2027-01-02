/**
 * Deterministic, offline, idempotent rebranding tool that transforms an upstream
 * DeepSeek Harness tree into Hack Dev Code naming and English-only locale layout.
 *
 * Rules are derived directly from the 0.2.3-alpha.3 rebrand diff (`841f76d3c5..48af862b02`)
 * and `docs/fork-delta.md`:
 * - `@deepseek-ai/*` -> `@hackdevcode/*` (preserving `@deepseek-ai/libreoffice-kit*`)
 * - Product names, GitHub org/repo URLs, Python modules (`hack_dev_code`)
 * - Product identity (`dev.hackdevcode.app`, `~/.hackdevcode`, `hackdevcode://`)
 * - Unchanged identifiers: `dsh`, `DSH_*`, `deepseek-official`, `deepseek-v4-*`, `DEEPSEEK_API_KEY`
 * - Non-English removal: `*.zh.md`, `*.i18n.yaml`, `zh*.json` locale files, `LOCALE_IDS = ['en']`,
 *   and `zh` dictionaries in client `locales.ts` / registration calls.
 *
 * Usage:
 *   npx tsx scripts/upstream-rebrand.ts <target-dir> [--rebrand-only] [--keep-non-english] [--dry-run]
 */

import {
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

/** Options controlling which rebrand stages run. */
export interface RebrandOptions {
  /** Remove `*.zh.md`, `*.i18n.yaml`, `zh*.json`, and `zh` dictionary entries (default: `true`). */
  readonly stripNonEnglish?: boolean
  /**
   * Apply fork product-identity rewrites (`dev.hackdevcode.app`, `~/.hackdevcode`, `hackdevcode://`)
   * in addition to the core scope/name mapping (default: `true`).
   */
  readonly productIdentity?: boolean
  /** Report planned edits without mutating disk (default: `false`). */
  readonly dryRun?: boolean
}

/** Deterministic summary returned by {@link rebrandTree}. */
export interface RebrandSummary {
  readonly scannedFiles: number
  readonly modifiedFiles: number
  readonly removedFiles: number
  readonly renamedPaths: number
  readonly skippedBinaryFiles: number
}

/** Sentinel preserving `@deepseek-ai/libreoffice-kit*` across all text rules. */
const LIBREOFFICE_SENTINEL = '\u0000HDC_PRESERVE_LIBREOFFICE_KIT\u0000'

/** Directories never entered during tree traversal. */
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', '.pnpm-store'])

/** Files preserved verbatim (upstream legal notices and licenses). */
const PRESERVE_FILES = new Set(['LICENSE', 'THIRD_PARTY_NOTICES.md'])

/** Known binary extensions skipped without reading content. */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.bmp', '.tif', '.tiff',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.7z', '.dmg', '.exe', '.msi', '.dll', '.so', '.dylib', '.node',
  '.onnx', '.bin', '.wasm', '.wav', '.mp3', '.ogg', '.mp4', '.webm', '.mov', '.avi',
  '.sqlite', '.db', '.pyc', '.pyo',
])

/**
 * Check whether a buffer appears to contain binary NUL bytes in its leading slice.
 * @param buffer - raw file bytes.
 * @returns `true` when NUL bytes are present, indicating binary content.
 */
export function isBinaryBuffer(buffer: Buffer): boolean {
  const limit = Math.min(buffer.byteLength, 8192)
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) return true
  }
  return false
}

/** Non-English built-in locale identifiers stripped when `stripNonEnglish` is enabled. */
const NON_ENGLISH_LOCALE_IDS = new Set(['zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt', 'ko'])

/**
 * Decide whether a repository-relative path is a non-English document or locale asset
 * that Hack Dev Code removes.
 * @param relativePath - POSIX-normalized path relative to repository root.
 * @returns `true` when the file should be deleted under `stripNonEnglish`.
 */
export function shouldRemovePath(relativePath: string): boolean {
  const posix = relativePath.replaceAll('\\', '/')
  if (/\.zh(?:-[A-Za-z]+)?\.(?:md|svg)$/u.test(posix)) return true
  if (posix.endsWith('.i18n.yaml')) return true
  if (/(?:^|\/)locale\/(?:.*\/)?(?:de|es|fr|ja|ko|pt|ru|zh)(?:-[A-Za-z]+)?\.json$/u.test(posix)) return true
  if (/(?:^|\/)locales\/(?:de|es|fr|ja|ko|pt|ru|zh)(?:-[A-Za-z]+)?\.(?:json|ts|tsx)$/u.test(posix)) return true
  return false
}

/**
 * Rebrand directory or file basenames that embed upstream Python/package identifiers.
 * @param name - single path segment (basename).
 * @returns rebranded basename, unchanged when no pattern matches.
 */
export function renamePathSegment(name: string): string {
  return name
    .replaceAll('deepseek_harness', 'hack_dev_code')
    .replaceAll('deepseek-harness', 'hack-dev-code')
}

/**
 * Apply deterministic text rebranding rules to one UTF-8 file's content.
 *
 * Preserves `@deepseek-ai/libreoffice-kit*`, `dsh`, `DSH_*`, `deepseek-official`,
 * `deepseek-v4-*`, and `DEEPSEEK_API_KEY`.
 * @param content - UTF-8 source text.
 * @param options - rebrand options (`productIdentity` defaults to `true`).
 * @returns rebranded UTF-8 text (idempotent on repeated calls).
 */
export function rebrandText(content: string, options: RebrandOptions = {}): string {
  const productIdentity = options.productIdentity ?? true
  let out = content.replaceAll('@deepseek-ai/libreoffice-kit', LIBREOFFICE_SENTINEL)

  // Core scope and product/repository mapping derived from 841f76d3c5..48af862b02.
  out = out
    .replaceAll('@deepseek-ai/', '@hackdevcode/')
    .replaceAll('github.com/deepseek-ai/deepseek-harness', 'github.com/hack-dev-code/hack-dev-code')
    .replaceAll('DeepSeek Harness', 'Hack Dev Code')
    .replaceAll('DEEPSEEK HARNESS', 'HACK DEV CODE')
    .replaceAll('deepseek harness', 'Hack Dev Code')
    .replaceAll('DeepSeek-Harness', 'Hack-Dev-Code')
    .replaceAll('deepseek-harness', 'hack-dev-code')
    .replaceAll('deepseek_harness', 'hack_dev_code')
    .replaceAll('DeepSeekHarness', 'HackDevCode')
    .replaceAll('@deepseek-ai-harness', '@hackdevcode-harness')
    // Standalone `@deepseek-ai` scope references (e.g. prose, `.npmrc` scope keys, URL-encoded scope).
    .replace(/@deepseek-ai(?![A-Za-z0-9_/-])/gu, '@hackdevcode')
    // Remaining word-bounded `deepseek-ai` GitHub org or slug references (libreoffice-kit is protected by sentinel).
    .replace(/\bdeepseek-ai\b/gu, 'hack-dev-code')

  if (productIdentity) {
    out = out
      .replaceAll('deepseek-aidsh-', 'hackdevcodedsh-')
      .replaceAll('com.deepseek.dsh', 'dev.hackdevcode.app')
      .replaceAll('com.deepseek.harness', 'dev.hackdevcode.app')
      .replaceAll('dsh://open', 'hackdevcode://open')
      .replaceAll('~/.dsh', '~/.hackdevcode')
      .replaceAll("DSH_HOME_DIR_NAME = '.dsh'", "DSH_HOME_DIR_NAME = '.hackdevcode'")
      .replaceAll('DSH_HOME_DIR_NAME = ".dsh"', 'DSH_HOME_DIR_NAME = ".hackdevcode"')
  }

  return out.replaceAll(LIBREOFFICE_SENTINEL, '@deepseek-ai/libreoffice-kit')
}

interface TextEdit {
  readonly start: number
  readonly end: number
  readonly replacement: string
}

function applyEdits(source: string, edits: readonly TextEdit[]): string {
  if (edits.length === 0) return source
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let out = source
  let lastStart = Number.POSITIVE_INFINITY
  for (const edit of sorted) {
    if (edit.end > lastStart) continue
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end)
    lastStart = edit.start
  }
  return out
}

/**
 * Strip `zh` locale constants and `locale.register(..., { zh, en })` references in TypeScript
 * files without relying on fragile multi-line regexes.
 * @param content - UTF-8 TypeScript or TSX source.
 * @param relativePath - POSIX-normalized path relative to repository root.
 * @returns updated source with `zh` dictionary entries removed when applicable.
 */
export function stripNonEnglishTypeScript(content: string, relativePath: string): string {
  const posix = relativePath.replaceAll('\\', '/')
  let out = content

  // Baseline locale list in @hackdevcode/dsh-client-locale.
  if (posix === 'packages/client/locale/src/locale-settings.ts') {
    out = out.replace(
      /export const LOCALE_IDS = \[[^\]]+\] as const/u,
      "export const LOCALE_IDS = ['en'] as const",
    )
  }

  // Only perform AST non-English dictionary stripping inside locale modules and registration sites.
  const isLocaleModule = /(?:^|\/)(?:[a-z-]+-)?locales?\.ts$/u.test(posix)
  const touchesLocaleRegister = out.includes('locale.register(') || /from '\.\/(?:[a-z-]+-)?locales?/u.test(out)
  if (!isLocaleModule && !touchesLocaleRegister) return out

  const scriptKind = posix.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(posix, out, ts.ScriptTarget.Latest, true, scriptKind)
  const edits: TextEdit[] = []

  if (isLocaleModule) {
    let hasEn = false
    const nonEnDecls: ts.VariableStatement[] = []
    const removed: { start: number; end: number }[] = []
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue
        if (decl.name.text === 'en') hasEn = true
        if (NON_ENGLISH_LOCALE_IDS.has(decl.name.text)) nonEnDecls.push(stmt)
      }
    }
    if (hasEn && nonEnDecls.length > 0) {
      for (const decl of nonEnDecls) {
        const start = decl.getFullStart()
        let end = decl.getEnd()
        while (end < out.length && (out[end] === '\r' || out[end] === '\n')) end += 1
        // Neighbouring dictionaries share the blank line between them; one joined edit keeps
        // `applyEdits` from dropping every second one as an overlap.
        const last = removed.at(-1)
        if (last !== undefined && start <= last.end) last.end = Math.max(last.end, end)
        else removed.push({ start, end })
      }
      for (const range of removed) edits.push({ ...range, replacement: '\n' })
    }
    // Rewrite `keyof typeof zh` -> `keyof typeof en` and `Record<keyof typeof zh, ...>` -> `typeof en`.
    const visitType = (node: ts.Node): void => {
      if (ts.isVariableStatement(node) && nonEnDecls.includes(node)) return
      if (ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName) && NON_ENGLISH_LOCALE_IDS.has(node.exprName.text) && hasEn) {
        edits.push({ start: node.exprName.getStart(sf), end: node.exprName.getEnd(), replacement: 'en' })
      }
      if (ts.isSatisfiesExpression(node) && ts.isTypeReferenceNode(node.type)) {
        const typeText = node.type.getText(sf)
        if (hasEn && typeText.includes('typeof zh')) {
          edits.push({
            start: node.type.getStart(sf),
            end: node.type.getEnd(),
            replacement: typeText.replaceAll('typeof zh', 'typeof en'),
          })
        }
      }
      ts.forEachChild(node, visitType)
    }
    if (hasEn) visitType(sf)
  }

  if (touchesLocaleRegister) {
    const visit = (node: ts.Node): void => {
      // Remove non-English import specifiers when imported alongside `en` from `./*locales.ts`.
      if (
        ts.isImportDeclaration(node)
        && ts.isStringLiteral(node.moduleSpecifier)
        && /\.\/(?:[a-z-]+-)?locales?(?:\.ts)?$/u.test(node.moduleSpecifier.text)
        && node.importClause?.namedBindings
        && ts.isNamedImports(node.importClause.namedBindings)
      ) {
        const elements = node.importClause.namedBindings.elements
        const hasEnImport = elements.some(el => el.name.text === 'en')
        const hasNonEn = elements.some(el => NON_ENGLISH_LOCALE_IDS.has(el.name.text))
        if (hasEnImport && hasNonEn) {
          const remaining = elements.filter(el => !NON_ENGLISH_LOCALE_IDS.has(el.name.text)).map(el => el.getText(sf)).join(', ')
          edits.push({
            start: node.importClause.namedBindings.getStart(sf),
            end: node.importClause.namedBindings.getEnd(),
            replacement: `{ ${remaining} }`,
          })
        }
      }
      // Rewrite `locale.register(NS, { en, ja, es, ... })` -> `locale.register(NS, { en })`.
      if (
        ts.isCallExpression(node)
        && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'register'
        && node.arguments.length >= 2
      ) {
        const dictArg = node.arguments[1]
        if (dictArg !== undefined && ts.isObjectLiteralExpression(dictArg)) {
          const hasEnProp = dictArg.properties.some(
            p => (ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p))
              && ts.isIdentifier(p.name) && p.name.text === 'en',
          )
          const hasNonEn = dictArg.properties.some(
            p => (ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p))
              && ts.isIdentifier(p.name) && NON_ENGLISH_LOCALE_IDS.has(p.name.text),
          )
          if (hasEnProp && hasNonEn) {
            const remaining = dictArg.properties
              .filter(p => !((ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p))
                && ts.isIdentifier(p.name) && NON_ENGLISH_LOCALE_IDS.has(p.name.text)))
              .map(p => p.getText(sf))
              .join(', ')
            edits.push({
              start: dictArg.getStart(sf),
              end: dictArg.getEnd(),
              replacement: `{ ${remaining} }`,
            })
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  return applyEdits(out, edits)
}

/**
 * Rebrand an entire exported upstream directory in place (deterministic, offline, idempotent).
 * @param rootDir - absolute or relative path to the exported upstream tree.
 * @param options - stage toggles and dry-run flag.
 * @returns counts of scanned, modified, removed, renamed, and skipped binary files.
 */
export function rebrandTree(rootDir: string, options: RebrandOptions = {}): RebrandSummary {
  const root = resolve(rootDir)
  const stripNonEnglish = options.stripNonEnglish ?? true
  const dryRun = options.dryRun ?? false

  let scannedFiles = 0
  let modifiedFiles = 0
  let removedFiles = 0
  let renamedPaths = 0
  let skippedBinaryFiles = 0

  // Pass 1 (post-order): rename any files/directories whose basename contains upstream names.
  const renamePass = (dir: string): void => {
    const entries = readdirSync(dir).sort()
    for (const entry of entries) {
      if (SKIP_DIRECTORIES.has(entry)) continue
      const full = join(dir, entry)
      const stat = lstatSync(full)
      if (stat.isDirectory()) renamePass(full)
      const nextName = renamePathSegment(entry)
      if (nextName !== entry) {
        renamedPaths += 1
        if (!dryRun) renameSync(full, join(dir, nextName))
      }
    }
  }
  renamePass(root)

  // Pass 2: remove non-English assets and rebrand UTF-8 text files deterministically.
  const processPass = (dir: string): void => {
    const entries = readdirSync(dir).sort()
    for (const entry of entries) {
      if (SKIP_DIRECTORIES.has(entry)) continue
      const full = join(dir, entry)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        processPass(full)
        continue
      }
      if (!stat.isFile()) continue

      const rel = relative(root, full).replaceAll('\\', '/')
      if (PRESERVE_FILES.has(rel)) continue
      if (stripNonEnglish && shouldRemovePath(rel)) {
        removedFiles += 1
        if (!dryRun) rmSync(full, { force: true })
        continue
      }

      scannedFiles += 1
      const ext = extname(basename(full)).toLowerCase()
      if (BINARY_EXTENSIONS.has(ext)) {
        skippedBinaryFiles += 1
        continue
      }

      const raw = readFileSync(full)
      if (isBinaryBuffer(raw)) {
        skippedBinaryFiles += 1
        continue
      }

      const before = raw.toString('utf8')
      let after = rebrandText(before, options)
      if (stripNonEnglish && (ext === '.ts' || ext === '.tsx' || ext === '.mts')) {
        after = stripNonEnglishTypeScript(after, rel)
      }
      if (after !== before) {
        modifiedFiles += 1
        if (!dryRun) writeFileSync(full, after, 'utf8')
      }
    }
  }
  processPass(root)

  return { scannedFiles, modifiedFiles, removedFiles, renamedPaths, skippedBinaryFiles }
}

function runCli(argv: readonly string[]): void {
  const args = argv.slice(2)
  let targetDir: string | undefined
  let stripNonEnglish = true
  let productIdentity = true
  let dryRun = false

  for (const arg of args) {
    if (arg === '--keep-non-english') stripNonEnglish = false
    else if (arg === '--rebrand-only') {
      stripNonEnglish = false
      productIdentity = false
    } else if (arg === '--dry-run') dryRun = true
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: npx tsx scripts/upstream-rebrand.ts <target-dir> [--rebrand-only] [--keep-non-english] [--dry-run]')
      return
    } else if (!arg.startsWith('-')) {
      targetDir = arg
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  if (targetDir === undefined) {
    throw new Error('Missing target directory. Usage: npx tsx scripts/upstream-rebrand.ts <target-dir> [options]')
  }

  const summary = rebrandTree(targetDir, { stripNonEnglish, productIdentity, dryRun })
  console.log(
    `upstream-rebrand${dryRun ? ' (dry-run)' : ''}: scanned=${summary.scannedFiles}, `
    + `modified=${summary.modifiedFiles}, removed=${summary.removedFiles}, `
    + `renamed=${summary.renamedPaths}, binarySkipped=${summary.skippedBinaryFiles}`,
  )
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli(process.argv)
}
