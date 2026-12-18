/** The official connectors the Connectors tab offers, in display order. */

/** Dictionary prefix of one connector's title and description: its package name without the scope prefix. */
export type ConnectorId = 'notion' | 'linear'

/** One official connector bundle. */
export interface Connector {
  /** Dictionary prefix of its title and description. */
  readonly id: ConnectorId
  /** npm package name of its bundle, released with DSH at the same version. */
  readonly packageName: string
}

/** Every official connector the fork ships, in display order; China-only connector packages are not part of it. */
export const CONNECTORS: readonly Connector[] = [
  { id: 'notion', packageName: '@hackdevcode/dsh-notion' },
  { id: 'linear', packageName: '@hackdevcode/dsh-linear' },
]
