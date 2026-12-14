/**
 * The image-describer row of the Models page: which model describes images for models that accept text only, over the
 * `llm-vision-bridge` settings namespace. A choice applies when it is made.
 */

import type { Context as ClientContext } from '@hackdevcode/cordis'
import type { ModelProviderGroup } from '@hackdevcode/dsh-api-settings-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@hackdevcode/dsh-client-store'
import type { SettingsFormPathOp, SettingsFormScope } from '@hackdevcode/dsh-client-ui-primitives/client'

/** Namespace of the vision bridge's settings. Spelled here: a client package must not depend on a Host package. */
export const IMAGE_DESCRIBER_NS = 'llm-vision-bridge'

/** The vision bridge settings this row edits. */
export interface ImageDescriberSettings {
  /** Provider route of the chosen vision model; empty for none. */
  provider: string
  /** Exact chosen vision model id; empty for none. */
  model: string
  /** Look for any installed model that accepts images when none is chosen or it fails. */
  autoSelect: boolean
  /** Read an image's text on this computer when no vision model can describe it. */
  ocr: boolean
}

/** The choice for `auto`: any installed model that accepts images. */
export const CHOICE_AUTO = 'auto'
/** The choice for reading text on this computer only. */
export const CHOICE_OCR = 'ocr'
/** The choice for leaving images as placeholders. */
export const CHOICE_OFF = 'off'

/** One model the describer choice offers. */
export interface ImageDescriberOption {
  /** Opaque value from {@link modelChoice}. */
  value: string
  /** Provider display name. */
  provider: string
  /** Model display name. */
  model: string
  /** A stored model the current catalog no longer lists. */
  missing?: boolean
}

/** What the row renders. */
export interface ImageDescriberState {
  /** Whether the Host serves the namespace and its value has loaded. */
  available: boolean
  /** Whether this deployment accepts settings writes. */
  writable: boolean
  /** The current choice value. */
  choice: string
  /** Model options, in catalog order. */
  models: readonly ImageDescriberOption[]
  /** Whether OCR runs when the chosen route fails. */
  ocrFallback: boolean
  /** A write is in flight. */
  saving: boolean
  /** The last write did not land. */
  failed: boolean
  /** Model catalog request state. */
  catalogStatus: 'idle' | 'loading' | 'ready' | 'error'
}

/** The face the row's slot registration injects. */
export interface ImageDescriberFace {
  hooks: {
    /** Row snapshot bound by the renderer as useImageDescriber. */
    imageDescriber: SnapshotStore<ImageDescriberState>
  }
  /** Apply a choice from the select. */
  choose: (value: string) => void
  /** Turn the OCR fallback on or off. */
  setOcrFallback: (on: boolean) => void
  /** Load the model catalog again. */
  retryCatalog: () => void
}

/**
 * The option value of one model; resolved by lookup, never parsed.
 * @param provider - provider route.
 * @param model - model id.
 * @returns the opaque value.
 */
export function modelChoice(provider: string, model: string): string {
  return `model\0${provider}\0${model}`
}

/** Bridges the `llm-vision-bridge` settings and the model catalog onto the row. */
export class ImageDescriberController {
  private groups: readonly ModelProviderGroup[] = []
  private catalogStatus: ImageDescriberState['catalogStatus'] = 'idle'
  private saving = false
  private failed = false
  private disposed = false
  private catalogGeneration = 0
  private readonly store: SnapshotStore<ImageDescriberState>
  private readonly unsubscribe: () => void

  /**
   * @param scope - bound `llm-vision-bridge` settings scope.
   * @param ctx - this plugin's context; its `remote.session` answers the model catalog.
   */
  constructor(private readonly scope: SettingsFormScope<ImageDescriberSettings>, private readonly ctx: ClientContext) {
    this.store = createSnapshotStore(this.projection())
    this.unsubscribe = scope.subscribe(() => {
      if (this.scope.getSnapshot().status === 'ready' && this.catalogStatus === 'idle') void this.loadCatalog()
      this.publish()
    })
    if (scope.getSnapshot().status === 'ready') void this.loadCatalog()
  }

  /**
   * Build the face the row's slot registration injects.
   * @returns the row snapshot and its actions.
   */
  inject(): ImageDescriberFace {
    return {
      hooks: { imageDescriber: this.store },
      choose: (value) => { void this.choose(value) },
      setOcrFallback: (on) => { void this.write([set('ocr', on)]) },
      retryCatalog: () => { this.refreshCatalog() },
    }
  }

  /** Reload the model catalog after providers change. */
  refreshCatalog(): void {
    if (this.disposed) return
    this.catalogGeneration += 1
    this.catalogStatus = 'idle'
    void this.loadCatalog()
  }

  /** Stop observing settings and ignore late answers. */
  dispose(): void {
    this.disposed = true
    this.catalogGeneration += 1
    this.unsubscribe()
  }

  private current(): ImageDescriberSettings {
    const value = this.scope.getSnapshot().value
    return { provider: value?.provider ?? '', model: value?.model ?? '', autoSelect: value?.autoSelect ?? true, ocr: value?.ocr ?? true }
  }

  private choice(): string {
    const { provider, model, autoSelect, ocr } = this.current()
    if (provider !== '' && model !== '') return modelChoice(provider, model)
    if (autoSelect) return CHOICE_AUTO
    return ocr ? CHOICE_OCR : CHOICE_OFF
  }

  private models(): ImageDescriberOption[] {
    const options: ImageDescriberOption[] = this.groups.flatMap(group => group.models.map(model => ({
      value: modelChoice(group.id, model.id), provider: group.name, model: model.name,
    })))
    const { provider, model } = this.current()
    const stored = modelChoice(provider, model)
    if (provider !== '' && model !== '' && !options.some(option => option.value === stored)) {
      options.push({ value: stored, provider, model, missing: true })
    }
    return options
  }

  private async choose(value: string): Promise<void> {
    if (value === this.choice()) return
    if (value === CHOICE_AUTO) {
      await this.write([...route('', ''), set('autoSelect', true)])
      return
    }
    if (value === CHOICE_OCR || value === CHOICE_OFF) {
      await this.write([...route('', ''), set('autoSelect', false), set('ocr', value === CHOICE_OCR)])
      return
    }
    const picked = this.groups.flatMap(group => group.models.map(model => ({ provider: group.id, model: model.id })))
      .find(candidate => modelChoice(candidate.provider, candidate.model) === value)
    if (picked === undefined) return
    // The chosen model is tried first; automatic selection stays on so another vision model covers its failures.
    await this.write([...route(picked.provider, picked.model), set('autoSelect', true)])
  }

  private async write(ops: readonly SettingsFormPathOp[]): Promise<void> {
    const snapshot = this.scope.getSnapshot()
    if (this.disposed || this.saving || snapshot.status !== 'ready' || !snapshot.writable) return
    this.saving = true
    this.failed = false
    this.publish()
    let landed: boolean
    try {
      landed = await this.scope.mutate(ops, snapshot.revision)
    } catch (_error) {
      // A rejected write is shown as not saved; the value stays as the Host last accepted it.
      landed = false
    }
    this.saving = false
    this.failed = !landed
    this.publish()
  }

  /** Load the catalog; callers check disposal, and a newer load or disposal makes this answer stale. */
  private async loadCatalog(): Promise<void> {
    const generation = this.catalogGeneration
    this.catalogStatus = 'loading'
    this.publish()
    let groups: readonly ModelProviderGroup[] | undefined
    try {
      const response = await this.ctx.remote.models.catalog()
      groups = response.ok ? response.value.groups : undefined
    } catch (_error) {
      // A connection that cannot answer shows the retry instead of an unhandled failure.
      groups = undefined
    }
    if (generation !== this.catalogGeneration) return
    if (groups !== undefined) this.groups = groups
    this.catalogStatus = groups === undefined ? 'error' : 'ready'
    this.publish()
  }

  private projection(): ImageDescriberState {
    const snapshot = this.scope.getSnapshot()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      choice: this.choice(),
      models: this.models(),
      ocrFallback: this.current().ocr,
      saving: this.saving,
      failed: this.failed,
      catalogStatus: this.catalogStatus,
    }
  }

  private publish(): void {
    if (!this.disposed) this.store.set(this.projection())
  }
}

/** One field write. */
function set(field: keyof ImageDescriberSettings, value: string | boolean): SettingsFormPathOp {
  return { op: 'set', path: [field], value }
}

/** The two writes that set the chosen route. */
function route(provider: string, model: string): SettingsFormPathOp[] {
  return [set('provider', provider), set('model', model)]
}
