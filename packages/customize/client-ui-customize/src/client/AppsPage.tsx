/** App Control page: the apps installed on the Host's machine, connected with one click to a generated MCP server. */

import { useEffect, useState } from 'react'
import type { CustomizeSnapshot } from '@hackdevcode/dsh-api-remotes/client'
import { Button, Switch, Tag } from '@hackdevcode/dsh-client-ui-primitives'
import type { CustomizeSectionInjected, CustomizeSectionProps } from './CustomizeSection.tsx'
import css from './CustomizeSection.module.css'

/** One connected app row. */
export type AppRow = CustomizeSnapshot['apps'][number]
/** One installed app row. */
export type InstalledAppRow = Awaited<ReturnType<CustomizeSectionInjected['installedApps']>>[number]

/** Props of {@link AppsPage}. */
export interface AppsPageProps {
  t: CustomizeSectionProps['t']
  busy: boolean
  /** Runs one change, then reads the page again; a refusal shows as the page's error line. */
  run: (change: () => Promise<void>) => void
  face: Pick<CustomizeSectionInjected, 'installedApps' | 'connectApp' | 'refreshApp' | 'setApp' | 'removeApp'>
  /** The connected apps. */
  rows: readonly AppRow[]
  /** The page's search text, lowercased and trimmed. */
  needle: string
  /** Shows a line under the page heading. */
  note: (message: string) => void
}

/** What a connected app offers, in one line. */
function summary(t: AppsPageProps['t'], app: AppRow): string {
  const parts = [
    app.clis.length > 0 ? t('appCli', { list: app.clis.join(', '), count: app.commands }) : t('appNoCli'),
  ]
  if (app.automation.length > 0) parts.push(t('appAutomation', { list: app.automation.slice(0, 3).join(', ') }))
  if (app.fileTypes > 0) parts.push(t('appFileTypes', { count: app.fileTypes }))
  if (app.controls > 0) parts.push(t('appControls', { count: app.controls }))
  return parts.join(' · ')
}

/**
 * The App Control page.
 * @param props - translations, the change runner, the Host calls, the connected apps and the search text.
 * @returns the page.
 */
export function AppsPage({ t, busy, run, face, rows, needle, note }: AppsPageProps) {
  const [installed, setInstalled] = useState<readonly InstalledAppRow[]>()
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [map, setMap] = useState(false)
  const [working, setWorking] = useState('')

  // The list is read when the page opens and when the person asks for it again.
  useEffect(() => {
    setLoadError('')
    face.installedApps(reload > 0).then(setInstalled, (reason: unknown) => { setLoadError((reason as Error).message) })
  }, [face, reload])

  const connectedBy = new Map(rows.map(row => [row.key, row]))
  const shown = (installed ?? []).filter(app => needle === '' || `${app.name} ${app.publisher} ${app.executable}`.toLowerCase().includes(needle))
  const connect = (app: InstalledAppRow) => {
    run(async () => {
      setWorking(app.name)
      try {
        const id = await face.connectApp({ key: app.key, map })
        note(t('appConnectedNote', { name: app.name, id }))
      } finally {
        setWorking('')
      }
    })
  }
  const recheck = (app: AppRow) => {
    run(async () => {
      setWorking(app.title)
      try {
        await face.refreshApp(app.id, map)
      } finally {
        setWorking('')
      }
    })
  }

  return (
    <>
      <p className={css.intro}>{t('appsIntro')}</p>
      <div className={css.option}>
        <Switch checked={map} onChange={setMap} label={t('appMap')} />
        {/* The switch's label names it for assistive technology; this shows the same words beside it. */}
        <span aria-hidden="true">{t('appMap')}</span>
      </div>
      {working !== '' && <p role="status" className={css.notice}>{t('appChecking', { name: working })}</p>}
      {rows.length > 0 && (
        <>
          <h3 className={css.subheading}>{t('appsConnectedTitle')}</h3>
          <ul className={css.cards}>
            {rows.map(app => (
              <li key={app.id} className={css.card}>
                <div className={css.head}>
                  <span className={css.name}>{app.title}</span>
                  {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
                  {app.note === '' && app.enabled && <Tag tone="success">{t('appReady')}</Tag>}
                  {!app.enabled && <Tag tone="neutral">{t('appOff')}</Tag>}
                  {app.playbook && <Tag tone="neutral">{t('appPlaybook')}</Tag>}
                  <span className={css.actions}>
                    <Switch
                      checked={app.enabled}
                      disabled={busy}
                      label={t('appSwitch', { name: app.title })}
                      onChange={(enabled) => { run(() => face.setApp(app.id, enabled)) }}
                    />
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => { recheck(app) }}>{t('appRefresh')}</Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => { run(() => face.removeApp(app.id)) }}>{t('appRemove')}</Button>
                  </span>
                </div>
                <p className={css.text}>{summary(t, app)}</p>
                <div className={css.head}>
                  {app.checks.map(check => (
                    <Tag key={check.name} tone={check.ok ? 'success' : 'danger'}>
                      {t(check.ok ? 'appCheckOk' : 'appCheckFailed', { name: check.name })}
                    </Tag>
                  ))}
                </div>
                {app.checks.filter(check => !check.ok).map(check => (
                  <p key={check.name} className={css.note}>{`${check.name}: ${check.detail}`}</p>
                ))}
                <p className={css.text}>{t('appTools', { id: app.id })}</p>
                <code className={css.code}>{app.server}</code>
                {app.note !== '' && <p className={css.note}>{app.note}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={css.head}>
        <h3 className={css.subheading}>{t('appsInstalledTitle')}</h3>
        <span className={css.actions}>
          <Button variant="ghost" size="sm" disabled={installed === undefined && loadError === ''} onClick={() => {
            setInstalled(undefined)
            setReload(count => count + 1)
          }}
          >
            {t('appListRefresh')}
          </Button>
        </span>
      </div>
      {loadError !== '' && <p role="alert" className={css.error}>{loadError}</p>}
      {installed === undefined && loadError === '' && <p className={css.intro}>{t('appLoading')}</p>}
      {installed !== undefined && installed.length === 0 && <p className={css.intro}>{t('appNone')}</p>}
      {shown.length > 0 && (
        <ul className={css.cards}>
          {shown.map((app) => {
            const connected = connectedBy.get(app.key)
            return (
              <li key={app.key} className={css.card}>
                <div className={css.head}>
                  <span className={css.name}>{app.name}</span>
                  {app.version !== '' && <Tag tone="neutral">{app.version}</Tag>}
                  <Tag tone="neutral">{app.kind}</Tag>
                  {connected !== undefined && <Tag tone="success">{t('appConnected')}</Tag>}
                  <span className={css.actions}>
                    {connected === undefined && (
                      <Button variant="primary" size="sm" disabled={busy} onClick={() => { connect(app) }}>{t('appConnect')}</Button>
                    )}
                  </span>
                </div>
                {app.publisher !== '' && <p className={css.text}>{app.publisher}</p>}
                <code className={css.code}>{app.executable}</code>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
