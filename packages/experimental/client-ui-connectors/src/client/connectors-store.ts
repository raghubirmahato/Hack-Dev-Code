/** Each official connector's installation state for the Connectors tab, read and switched through the Host plugin manager. */
import type { Context as ClientContext } from '@hackdevcode/cordis'
import type { BundleInfo, ChangeResult, RestartReason } from '@hackdevcode/dsh-api-remotes/client'
import type { LocaleSnapshot } from '@hackdevcode/dsh-client-locale/client'
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { HostObservable } from '@hackdevcode/dsh-client-ui-slots/client'
import { CONNECTORS } from './connectors.ts'

/** Whether the profile holds a connector's bundle, and whether it is switched on. */
export type ConnectorStatus = 'missing' | 'installed' | 'enabled'

/** Why the Host did not apply a connector's latest switch. */
export interface ConnectorSwitchRefusal {
  /** Package name of the connector whose switch was not applied. */
  readonly packageName: string
  /** The outcome the Host reported; `failed` also covers a refused answer. */
  readonly kind: 'failed' | 'overridden' | 'cancelled' | 'restart-required'
  /** Why a `restart-required` switch waits for the next start, when the Host supplies a reason. */
  readonly restartReason?: RestartReason | undefined
}

/** The tab's state; connectors are keyed by package name once a read succeeded. */
export interface ConnectorsState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly connectors: Readonly<Record<string, ConnectorStatus>>
  /** Package names of the connectors whose switch is being written or read back. */
  readonly busy: readonly string[]
  /** The latest switch the Host did not apply; null once another switch starts or one is applied. */
  readonly refusal: ConnectorSwitchRefusal | null
}

/** The face the tab's slot entry injects. */
export interface ConnectorsFace {
  /** Tab state and the interface language, bound by the renderer as useConnectors and useLocale. */
  hooks: { connectors: SnapshotStore<ConnectorsState>; locale: HostObservable<LocaleSnapshot> }
  /** DSH release the install buttons ask for; undefined in a build that carries none. */
  version: string | undefined
  /** Read the states unless a read already ran. */
  ensure: () => void
  /** Read the states again. */
  retry: () => void
  /** Switch an installed connector's bundle on or off, then read the states again. */
  setEnabled: (packageName: string, enabled: boolean) => void
}

/**
 * Reads the connectors' states through `pluginManager.listBundles`, where only the latest read publishes, and switches
 * a connector's bundle through `pluginManager.setBundleEnabled`.
 */
export class ConnectorsController {
  /** Tab state published to the tab. */
  readonly store: SnapshotStore<ConnectorsState> = createSnapshotStore<ConnectorsState>({
    status: 'idle', connectors: {}, busy: [], refusal: null,
  })
  private read = 0
  private disposed = false

  /** @param ctx - the plugin context whose `remote.pluginManager` namespace answers. */
  constructor(private readonly ctx: ClientContext) {}

  /** Stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Build the tab's injected face.
   * @param version - the DSH release the install buttons ask for.
   * @returns the tab's state source and actions.
   */
  face(version: string | undefined): ConnectorsFace {
    return {
      hooks: { connectors: this.store, locale: this.ctx.locale },
      version,
      ensure: () => { if (this.store.getSnapshot().status === 'idle') void this.load() },
      retry: () => { void this.load() },
      setEnabled: (packageName, enabled) => { void this.setEnabled(packageName, enabled) },
    }
  }

  /** Read the states again after the profile's bundles changed, once the tab has asked for them. */
  changed(): void {
    if (this.store.getSnapshot().status !== 'idle') void this.load()
  }

  private async load(): Promise<void> {
    const read = ++this.read
    // A ready list stays visible while a later read runs.
    if (this.store.getSnapshot().status !== 'ready') this.patch({ status: 'loading' })
    const names = CONNECTORS.map(connector => connector.packageName)
    const answer = await this.ctx.remote.pluginManager.listBundles({ names })
    if (this.disposed || read !== this.read) return
    if (!answer.ok) {
      this.patch({ status: 'error' })
      return
    }
    const bundles = new Map(answer.value.map(bundle => [bundle.name, bundle]))
    this.patch({
      status: 'ready',
      connectors: Object.fromEntries(CONNECTORS.map(connector => [connector.packageName, statusOf(bundles.get(connector.packageName))])),
    })
  }

  /** A connector stays busy through the read that follows its write, while its switch still shows the earlier state. */
  private async setEnabled(packageName: string, enabled: boolean): Promise<void> {
    this.patch({ busy: [...this.store.getSnapshot().busy, packageName], refusal: null })
    const answer = await this.ctx.remote.pluginManager.setBundleEnabled(packageName, enabled)
    if (this.disposed) return
    const refusal = refusalOf(packageName, answer)
    if (refusal !== undefined) this.patch({ refusal })
    await this.load()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- dispose() can run during the await.
    if (this.disposed) return
    this.patch({ busy: this.store.getSnapshot().busy.filter(name => name !== packageName) })
  }

  private patch(change: Partial<ConnectorsState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...change })
  }
}

function statusOf(bundle: BundleInfo | undefined): ConnectorStatus {
  if (bundle?.installed !== true) return 'missing'
  return bundle.enabled ? 'enabled' : 'installed'
}

/** A switch that did not reach `applied`; a refused answer is reported as `failed`. */
function refusalOf(
  packageName: string,
  answer: { ok: true; value: ChangeResult } | { ok: false },
): ConnectorSwitchRefusal | undefined {
  if (!answer.ok) return { kind: 'failed', packageName }
  const { application, restartReason } = answer.value
  if (application === 'applied') return undefined
  if (application === 'restart-required') {
    return {
      kind: 'restart-required',
      packageName,
      ...restartReason === undefined ? {} : { restartReason },
    }
  }
  if (application === 'overridden') return { kind: 'overridden', packageName }
  if (application === 'cancelled') return { kind: 'cancelled', packageName }
  return { kind: 'failed', packageName }
}
