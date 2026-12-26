/**
 * Target validation for `desktop_open` across every platform: refuses exploit-vector protocol handlers,
 * script-executing schemes, `mshta`/`.hta` launchers, UNC network paths, and non-local `file://` URLs.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/open-target
 */

import { existsSync } from 'node:fs'
import { CuaDriverError } from './error.ts'

/** Protocol schemes refused because their handlers execute scripts or are known OS exploit vectors. */
const BLOCKED_SCHEMES: ReadonlySet<string> = new Set([
  // Known OS and Office protocol-handler exploit vectors.
  'ms-msdt',
  'search-ms',
  'search',
  'ms-officecmd',
  'ms-appinstaller',
  // Script-executing and active-content URI schemes.
  'mshta',
  'vbscript',
  'javascript',
  'jscript',
  'ecmascript',
  'livescript',
  'mocha',
  'data',
  'mhtml',
  'ms-its',
  'its',
  'ms-itss',
  'mk',
  'hcp',
  'wscript',
  'cscript',
  'powershell',
  'pwsh',
  'cmd',
])

/** Decode a URL pathname without throwing on malformed percent-escapes. */
function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/** Reject `mshta` / `mshta.exe` executables and `.hta` HTML Applications that launch `mshta.exe`. */
function assertNotMshtaOrHta(pathValue: string, displayTarget: string): void {
  const unquoted = pathValue.replace(/^["']|["']$/gu, '')
  const normalized = unquoted.replace(/\.+$/u, '')
  const lastSep = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  const base = lastSep >= 0 ? normalized.slice(lastSep + 1) : normalized
  if (/^mshta(?:\.exe)?$/iu.test(base) || /^mshta(?:\.exe)?(?:\s|$)/iu.test(unquoted)) {
    throw new CuaDriverError(
      `Refused to open "${displayTarget}": mshta executes arbitrary scripts and is a common exploit vector. `
      + 'If you trust this target, open it yourself.',
      'CUA_DRIVER_REJECTED',
    )
  }
  if (/\.hta$/iu.test(base)) {
    throw new CuaDriverError(
      `Refused to open "${displayTarget}": .hta files launch mshta to execute scripts. `
      + 'If you trust this file, open it yourself.',
      'CUA_DRIVER_REJECTED',
    )
  }
}

/**
 * Validate a `desktop_open` target before handing it to the OS default handler (`Start-Process`, `xdg-open`, etc.).
 * Refuses known exploit-vector protocol handlers, script-executing schemes, `mshta`/`.hta` targets, UNC paths,
 * and `file://` URLs with a host other than empty or `localhost`.
 * @param target - raw path, URL, or URI passed to `desktop_open`.
 * @returns the trimmed target when it is safe to hand to the OS handler.
 */
export function assertSafeOpenTarget(target: string): string {
  const trimmed = target.trim()
  if (trimmed.length === 0) {
    throw new CuaDriverError('target must be a non-empty path, URL or URI', 'CUA_DRIVER_INVALID_ARGUMENT')
  }

  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new CuaDriverError(
      'Refused to open target containing control characters: control characters can alter how the OS parses a path or URI. '
      + 'If you trust this target, open it yourself.',
      'CUA_DRIVER_REJECTED',
    )
  }

  if (/^[/\\]{2}/u.test(trimmed)) {
    throw new CuaDriverError(
      `Refused to open "${trimmed}": UNC and network paths are blocked because opening them can send your Windows NTLM `
      + 'credentials to a remote host. If you trust this location, open it yourself.',
      'CUA_DRIVER_REJECTED',
    )
  }

  // A single-letter prefix (`C:\...`, `C:/...`) is a Windows drive path, not a URI scheme.
  if (/^[A-Za-z]:/u.test(trimmed)) {
    assertNotMshtaOrHta(trimmed, trimmed)
    return trimmed
  }

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]+):/u.exec(trimmed)
  if (schemeMatch?.[1] !== undefined) {
    const scheme = schemeMatch[1].toLowerCase()
    if (scheme === 'file') {
      let parsed: URL
      try {
        parsed = new URL(trimmed)
      } catch (error) {
        throw new CuaDriverError(
          `Refused to open "${trimmed}": malformed file:// URL. If you trust this file, open it yourself.`,
          'CUA_DRIVER_REJECTED',
          { cause: error },
        )
      }
      const host = parsed.hostname.toLowerCase()
      if (host !== '' && host !== 'localhost') {
        throw new CuaDriverError(
          `Refused to open "${trimmed}": file:// URLs with a non-local host ("${host}") are blocked because opening them `
          + 'can send your Windows NTLM credentials to that host. If you trust this location, open it yourself.',
          'CUA_DRIVER_REJECTED',
        )
      }
      const decodedPath = decodePath(parsed.pathname)
      if (parsed.pathname.startsWith('//') || /^\/?[/\\]{2}/u.test(decodedPath)) {
        throw new CuaDriverError(
          `Refused to open "${trimmed}": file:// URLs targeting a UNC or network path are blocked because opening them `
          + 'can send your Windows NTLM credentials to a remote host. If you trust this location, open it yourself.',
          'CUA_DRIVER_REJECTED',
        )
      }
      assertNotMshtaOrHta(decodedPath, trimmed)
      return trimmed
    }

    if (BLOCKED_SCHEMES.has(scheme)) {
      throw new CuaDriverError(
        `Refused to open "${trimmed}": the "${scheme}:" protocol handler is blocked because it can execute scripts `
        + 'or trigger known OS handler exploits when steered by untrusted text. If you trust this target, open it yourself.',
        'CUA_DRIVER_REJECTED',
      )
    }

    return trimmed
  }

  assertNotMshtaOrHta(trimmed, trimmed)
  return trimmed
}

/**
 * Whether what is to be opened is the plain name of an app, such as `Settings`, and not a file, folder or address.
 * @param target - what was asked for.
 * @param platform - the system; Windows finds a program by such a name itself.
 * @returns true for words without a path, scheme or file ending that name no file here.
 */
export function namesApp(target: string, platform: string = process.platform): boolean {
  return platform !== 'win32' && /^[\p{L}\p{N}][\p{L}\p{N} +_-]*$/u.test(target) && !existsSync(target)
}
