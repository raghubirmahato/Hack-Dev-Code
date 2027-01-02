// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@hackdevcode/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@hackdevcode/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@hackdevcode/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, RemoteError } from '@hackdevcode/dsh-client-test-runtime'
import type { SettingsNamespaceView } from '@hackdevcode/dsh-api-remotes/client'
import type { PermissionCatalog, PresetOption } from '@hackdevcode/dsh-permission-presets/client'
import { SettingsDescribeMirror } from '@hackdevcode/dsh-client-ui-settings/src/client/settings-mirror.ts'
import {
  PermissionConfirmationHost, type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import { PermissionRow, type PermissionRowProps } from '../src/client/PermissionRow.tsx'
import { PermissionConfirmationController } from '../src/client/confirmation.ts'
import { accessEn, en } from '../src/client/locales.ts'
import { displayPermissionPreset, FULL_ACCESS_PRESET } from '../src/client/presentation.ts'
import { PermissionModeRegistry } from '../src/client/registry.ts'
import { PermissionPresetSettingsController } from '../src/client/settings-store.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

const BUILT_IN: PresetOption[] = ['read-only', 'workspace-write', 'danger-full-access'].map(value => ({ value, name: value }))
const AUTO: PresetOption = { value: 'auto', name: 'auto', requiresConfirmation: true }

/** Controller + confirmation controller sharing one real mirror over the scripted context. */
function derivedFixture(remote: { settings: object }, withRegistry = true, defaultOptions = [...BUILT_IN, AUTO]) {
  const connection = { generation: createSnapshotStore({ id: 1, host: { home: '/host' } }) }
  const ctx = { get: (name: string) => (name === 'connection' ? connection : undefined), remote } as never
  const mirror = new SettingsDescribeMirror(ctx)
  const registry = withRegistry ? buildRegistry() : new PermissionModeRegistry()
  const catalog: PermissionCatalog = { options: [], defaultPreset: 'read-only', defaultOptions }
  const directory = { store: createSnapshotStore({ value: catalog }), load: () => Promise.resolve(catalog) }
  const controller = new PermissionPresetSettingsController(mirror, ctx, directory)
  const confirmations = new PermissionConfirmationController(mirror, ctx, registry, directory.store)
  return { controller, confirmations, registry }
}

afterEach(cleanup)

const SCHEMA = {
  uid: 5,
  refs: {
    1: { type: 'const', value: 'read-only' },
    2: { type: 'const', value: 'workspace-write' },
    3: { type: 'const', value: 'danger-full-access' },
    4: { type: 'union', list: [1, 2, 3] },
    5: { type: 'object', dict: { defaultPreset: 4 } },
  },
}

function view(defaultPreset: string, revision = 0, skipConfirmations: string[] = []): SettingsNamespaceView {
  return {
    ns: 'permission',
    schema: SCHEMA,
    value: { defaultPreset, skipConfirmations },
    base: { defaultPreset: 'read-only', skipConfirmations: [] },
    autoGenerate: true, applies: 'live',
    secrets: [],
    revision,
  }
}

/** The settings namespace answers over the Remote carrier, which has no envelope. */
function ok<T>(value: T) {
  return { ok: true as const, value }
}

const dictionary: Record<string, string> = en
const t: PermissionRowProps['t'] = key => dictionary[key] ?? key
const tAccess: PermissionConfirmationHostProps['t'] = makeTranslate(accessEn)
type AttentionSnapshot = Parameters<Parameters<PermissionRowProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: PermissionRowProps['useSessionStatus'] = selector => selector(noAttention)
const runtime = {
  useSessions: (() => { throw new Error('unused') }) as never,
  useSessionStatus,
  usePanelInfo, useSessionRetainInfo: () => undefined, useResource,
  useWorkspaces: (() => { throw new Error('unused') }) as never,
  ...allowAllAccess,
  useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
}

function buildRegistry() {
  const registry = new PermissionModeRegistry()
  registry.register('read-only', option => ({
    label: displayPermissionPreset('read-only', option.name, key => t(key)),
  }))
  registry.register('workspace-write', option => ({
    label: displayPermissionPreset('workspace-write', option.name, key => t(key)),
  }))
  registry.register(FULL_ACCESS_PRESET, option => ({
    label: displayPermissionPreset(FULL_ACCESS_PRESET, option.name, key => t(key)),
    defaultConfirmation: {
      title: t('confirm.title'),
      description: t('confirm.description'),
      acknowledgeLabel: t('confirm.acknowledge'),
      cancelLabel: t('confirm.cancel'),
      confirmLabel: t('confirm.enable'),
    },
  }))
  registry.register('auto', () => ({
    label: '\u81ea\u52a8\u5ba1\u67e5',
    badge: 'EXP',
    confirmation: {
      title: '\u786e\u8ba4\u542f\u7528\u81ea\u52a8\u5ba1\u67e5\uff08\u5b9e\u9a8c\uff09\uff1f',
      description: '\u81ea\u52a8\u5ba1\u67e5\u4e0d\u4f7f\u7528\u6c99\u7bb1\u3002',
      acknowledgeLabel: 'I understand these risks and want to continue',
      confirmLabel: '\u542f\u7528\u81ea\u52a8\u5ba1\u67e5',
    },
  }))
  return registry
}

function mount(fixture: ReturnType<typeof derivedFixture>) {
  const { controller, confirmations, registry } = fixture
  const confirm = (preset: string) => confirmations.ask({ preset, target: 'default' })
  const cancelConfirmation = () => {
    confirmations.cancel(request => request.target === 'default')
  }
  const hostProps = {
    usePendingConfirmation: bindSnapshotSelector(confirmations.pending),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePermissionSkip: bindSnapshotSelector(confirmations.skipState),
    renderSlot: () => null,
    confirm: (remember: boolean) => { confirmations.confirm(remember) },
    cancel: () => { confirmations.cancel() },
    t: tAccess,
  } as never as PermissionConfirmationHostProps
  return render(
    <>
      <PermissionRow
        {...runtime}
        load={() => controller.load()}
        select={(preset, options) => controller.select(preset, options)}
        confirm={confirm}
        cancelConfirmation={cancelConfirmation}
        usePermission={bindSnapshotSelector(controller.store)}
        usePermissionModes={bindSnapshotSelector(registry.store)}
        usePendingConfirmation={bindSnapshotSelector(confirmations.pending)}
        t={t}
      />
      <PermissionConfirmationHost {...hostProps} />
    </>,
  )
}

describe('PermissionRow', () => {
  it('loads the descriptor, renders dynamic registry modes including Auto, and selects a new default', async () => {
    const mutate = vi.fn(() => Promise.resolve(ok(view('workspace-write', 1))))
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    })
    mount(fixture)
    const button = await screen.findByRole('button', { name: 'Read Only' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['Read Only', 'Workspace Write', 'Full access', '\u81ea\u52a8\u5ba1\u67e5EXP'])
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(button.getAttribute('aria-expanded')).toBe('false') })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read Only' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Workspace Write' }))
    await screen.findByRole('button', { name: 'Workspace Write' })
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('requires explicit acknowledgement and combines defaultPreset with skipConfirmations in one revision-checked mutation', async () => {
    let revision = 0
    let savedDefault = 'read-only'
    let savedSkips: string[] = []
    const mutate = vi.fn((_ns: string, ops: Array<{ op: 'set'; path: string[]; value: string | string[] }>, expectedRevision: number) => {
      if (expectedRevision !== revision) {
        return Promise.resolve({
          ok: false as const,
          error: new RemoteError('settings/conflict', 'stale revision', {
            ns: 'permission', expected: expectedRevision, actual: revision,
          }),
        })
      }
      for (const edit of ops) {
        if (edit.path[0] === 'defaultPreset') savedDefault = edit.value as string
        if (edit.path[0] === 'skipConfirmations') savedSkips = edit.value as string[]
      }
      revision += 1
      return Promise.resolve(ok(view(savedDefault, revision, savedSkips)))
    })
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: true, namespaces: [view(savedDefault, revision, savedSkips)] })),
        mutate,
      },
    })
    mount(fixture)
    fireEvent.click(await screen.findByRole('button', { name: 'Read Only' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Full access' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Enable Full access?' })).toBeNull()

    // Confirm Full access with "Don't remind me next time" checked: ONE atomic mutation with both edits.
    fireEvent.click(screen.getByRole('button', { name: 'Read Only' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Full access' }))
    const dialog = screen.getByRole('dialog', { name: 'Enable Full access?' })
    const enable = screen.getByRole('button', { name: 'Enable Full access' })
    expect((enable as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'I understand the risks and want to continue' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Don’t remind me next time' }))
    fireEvent.click(enable)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate).toHaveBeenLastCalledWith(
      'permission',
      [
        { op: 'set', path: ['defaultPreset'], value: 'danger-full-access' },
        { op: 'set', path: ['skipConfirmations'], value: ['danger-full-access'] },
      ],
      0,
    )
    expect(dialog.isConnected).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()

    // Auto mode is dynamically selectable as default and shares the same confirmation host.
    fireEvent.click(await screen.findByRole('button', { name: 'Full access' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '\u81ea\u52a8\u5ba1\u67e5 EXP' }))
    expect(screen.getByRole('dialog', { name: '\u786e\u8ba4\u542f\u7528\u81ea\u52a8\u5ba1\u67e5\uff08\u5b9e\u9a8c\uff09\uff1f' })).toBeDefined()
    fireEvent.click(screen.getByRole('checkbox', { name: 'I understand these risks and want to continue' }))
    fireEvent.click(screen.getByRole('button', { name: '\u542f\u7528\u81ea\u52a8\u5ba1\u67e5' }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    await screen.findByRole('button', { name: '\u81ea\u52a8\u5ba1\u67e5' })

    // Re-selecting Full access now skips confirmation because skipConfirmations was persisted atomically.
    fireEvent.click(screen.getByRole('button', { name: '\u81ea\u52a8\u5ba1\u67e5' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Full access' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(3) })
    // Passing rememberSkip when already skipped omits a redundant skipConfirmations edit.
    await fixture.controller.select('danger-full-access', { rememberSkip: true })
    expect(mutate).toHaveBeenLastCalledWith(
      'permission',
      [{ op: 'set', path: ['defaultPreset'], value: 'danger-full-access' }],
      3,
    )
  })

  it('shows the Host names when no mode is registered and disables a mode that lacks its required warning', async () => {
    const mutate = vi.fn()
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    }, false)
    mount(fixture)
    fireEvent.click(await screen.findByRole('button', { name: 'Read Only' }))
    const auto = screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Auto' })
    expect(auto.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Danger Full Access' }).disabled).toBe(false)
    // The controller refuses the switch as well, so the row saves nothing.
    expect(await fixture.confirmations.ask({ preset: 'auto', target: 'default' })).toEqual({ confirmed: false, remember: false })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('saves the displayed fallback when the saved default is no longer offered', async () => {
    let saved = 'auto'
    const mutate = vi.fn((_ns: string, ops: Array<{ value: string }>) => {
      saved = ops[0]!.value
      return Promise.resolve(ok(view(saved, 1)))
    })
    const fixture = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: true, namespaces: [view(saved)] })),
        mutate,
      },
    }, true, BUILT_IN)
    mount(fixture)
    // Auto is saved but not offered, so the row shows the catalog's own default.
    const button = await screen.findByRole('button', { name: 'Read Only' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read Only' }))
    await waitFor(() => {
      expect(mutate).toHaveBeenCalledExactlyOnceWith('permission', [{ op: 'set', path: ['defaultPreset'], value: 'read-only' }], 0)
    })
    await waitFor(() => { expect(fixture.controller.store.getSnapshot().savedValue).toBe('read-only') })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read Only' }))
    await Promise.resolve()
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('hides an unavailable namespace and disables a read-only provider', async () => {
    const absent = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [] })),
        mutate: vi.fn(),
      },
    })
    const rendered = mount(absent)
    await waitFor(() => { expect(rendered.container.textContent).toBe('') })
    rendered.unmount()

    const readonly = derivedFixture({
      settings: {
        describe: () => Promise.resolve(ok({ writable: false, hasDocument: false, namespaces: [view('read-only')] })),
        mutate: vi.fn(),
      },
    })
    mount(readonly)
    expect((await screen.findByRole('button', { name: 'Read Only' })).hasAttribute('disabled')).toBe(true)
  })

  it('shows loading and a contained write error', async () => {
    const describe = Promise.withResolvers<ReturnType<typeof ok<{
      writable: boolean
      namespaces: SettingsNamespaceView[]
    }>>>()
    const fixture = derivedFixture({
      settings: {
        describe: () => describe.promise,
        mutate: () => Promise.resolve({
          ok: false as const,
          error: new RemoteError('settings/conflict', 'changed elsewhere', {
            ns: 'permission', expected: 1, actual: 2,
          }),
        }),
      },
    })
    mount(fixture)
    expect((await screen.findByRole('button', { name: 'Loading' })).hasAttribute('disabled')).toBe(true)
    describe.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] }))
    const button = await screen.findByRole('button', { name: 'Read Only' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Workspace Write' }))
    expect((await screen.findByRole('alert')).textContent).toBe('changed elsewhere')
  })
})
