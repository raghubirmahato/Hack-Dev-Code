/**
 * Visiting device platform for client-only capabilities. The desktop preload
 * marks the document root; browsers fall back to their reported platform.
 * @param document - product document.
 * @param navigator - browser device identification.
 * @returns the platform the page runs on.
 */
export function clientPlatform(document: Document, navigator: Navigator): 'macos' | 'windows' | 'linux' {
  const device = document.documentElement.dataset.platform ?? navigator.platform
  return /darwin|mac|iphone|ipad/iu.test(device) ? 'macos' : /win/iu.test(device) ? 'windows' : 'linux'
}
