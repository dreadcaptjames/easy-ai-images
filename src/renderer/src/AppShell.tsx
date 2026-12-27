import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppState, GalleryItem, GenRequest, Tool } from '../../shared/types'
import { api, bytes, duration, useEvent } from './api'
import { Create, type Prefill } from './Create'
import { Discover } from './Discover'
import { Gallery } from './Gallery'
import { Models } from './Models'
import { SettingsPage } from './SettingsPage'
import { Setup } from './Setup'
import { Bar, ShellContext, useShell, type Page, type Shell } from './ui'

const PAGES: { id: Page; label: string }[] = [
  { id: 'create', label: 'Create' }, { id: 'discover', label: 'Find models' }, { id: 'models', label: 'My models' }, { id: 'gallery', label: 'Gallery' }, { id: 'settings', label: 'Settings' }
]

export function AppShell() {
  const [state, setState] = useState<AppState>()
  const [page, setPage] = useState<Page>('create')
  const [notice, setNotice] = useState<{ text: string; key: number }>()
  const [prefill, setPrefill] = useState<Prefill>()
  const patch = (part: Partial<AppState>) => setState((old) => old && { ...old, ...part })

  useEffect(() => { void api.getState().then(setState) }, [])
  useEvent('engine', (engine) => patch({ engine }))
  useEvent('downloads', (downloads) => patch({ downloads }))
  useEvent('jobs', (jobs) => patch({ jobs }))
  useEvent('settings', (settings) => patch({ settings }))
  useEvent('update', (update) => patch({ update }))

  const say = useCallback((text: string) => setNotice({ text, key: Date.now() }), [])
  const attempt = useCallback(async (work: () => Promise<unknown>) => {
    try { await work() } catch (error) { say(error instanceof Error ? error.message : String(error)) }
  }, [say])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), 7000)
    return () => clearTimeout(timer)
  }, [notice])

  const open = useCallback((next: Omit<Prefill, 'key'>) => { setPrefill({ ...next, key: Date.now() }); setPage('create') }, [])
  const shell = useMemo<Shell | undefined>(() => state && {
    state, attempt, say, go: setPage,
    reuse: (item: GalleryItem) => open({ request: item.request }),
    startFrom: (item: GalleryItem) => void attempt(async () => open({ startImage: await api.useAsStartImage(item.id) })),
    improve: (item: GalleryItem, tool: Tool) => void attempt(async () => { await api.improve(item.id, tool); open({}) }),
    useModel: (id: string) => open({ request: { modelId: id } as Partial<GenRequest> })
  }, [state, attempt, say, open])
  if (!state || !shell) return null

  const { engine } = state
  const needsSetup = engine.phase === 'not-installed' || engine.phase === 'installing' || engine.phase === 'install-failed'
  return (
    <ShellContext value={shell}>
      {needsSetup ? <Setup /> : (
        <div className="shell">
          <nav aria-label="Main">
            {PAGES.map(({ id, label }) => <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>{label}</button>)}
            <div className="nav-foot"><UpdateNotice /><DownloadSummary onOpen={() => setPage('models')} /><EngineStatus /></div>
          </nav>
          {/* Create stays alive in the background so a half-written prompt survives a trip to another page. */}
          <main hidden={page !== 'create'}><Create prefill={prefill} visible={page === 'create'} /></main>
          {page === 'discover' && <main><Discover /></main>}
          {page === 'models' && <main><Models /></main>}
          {page === 'gallery' && <main><Gallery /></main>}
          {page === 'settings' && <main><SettingsPage /></main>}
        </div>
      )}
      <div className="notice" role="status" data-shown={Boolean(notice)}>{notice?.text}</div>
    </ShellContext>
  )
}

export function UpdateNotice({ inSettings }: { inSettings?: boolean }) {
  const { state, attempt } = useShell()
  const { update } = state
  const [later, setLater] = useState<string>()
  if (!('version' in update) || !update.version || (!inSettings && later === update.version)) return null
  return (
    <div className="update">
      <strong>{update.phase === 'ready' ? 'Update ready' : `Version ${update.version} is out`}</strong>
      {update.phase === 'downloading' && <Bar label="Downloading the update" value={update.progress} />}
      {update.phase === 'ready' && <small>The app closes for a moment and opens again.</small>}
      {update.phase === 'error' && <small>{update.error}</small>}
      <div className="actions">
        {(update.phase === 'available' || update.phase === 'error') && <button onClick={() => void attempt(api.downloadUpdate)}>{update.phase === 'error' ? 'Try again' : 'Update'}</button>}
        {update.phase === 'ready' && <button className="primary" onClick={() => void attempt(api.installUpdate)}>Restart now</button>}
        {!inSettings && update.phase !== 'downloading' && <button className="quiet" onClick={() => setLater(update.version)}>Later</button>}
      </div>
    </div>
  )
}

function DownloadSummary({ onOpen }: { onOpen(): void }) {
  const active = useDownloads()
  if (!active.items.length) return null
  return (
    <button className="download-summary" onClick={onOpen}>
      <span>{active.failed ? `${active.failed} download${active.failed > 1 ? 's need' : ' needs'} attention` : `Downloading ${active.items.length}`}</span>
      <Bar value={active.total ? active.received / active.total : undefined} label="Downloads" />
      <small>{active.speed ? `${bytes(active.speed)}/s, ${duration((active.total - active.received) / active.speed)}` : `${bytes(active.received) || '0 MB'} of ${bytes(active.total)}`}</small>
    </button>
  )
}

export function useDownloads() {
  const { state } = useShell()
  const items = state.downloads.filter((d) => d.status !== 'done')
  const sum = (pick: (d: (typeof items)[number]) => number) => items.reduce((total, d) => total + pick(d), 0)
  return { items, failed: items.filter((d) => d.status === 'error').length, received: sum((d) => d.received), total: sum((d) => d.total), speed: sum((d) => d.speed) }
}

function EngineStatus() {
  const { state, attempt } = useShell()
  const { engine } = state
  if (engine.phase === 'ready') return <p className="engine ok">Ready<small>{engine.device === 'cpu' ? 'Using the processor (slow)' : engine.device}</small></p>
  if (engine.phase === 'crashed') return (
    <div className="engine bad">Engine stopped<small>{engine.error.split('\n')[0]}</small><button onClick={() => void attempt(api.restartEngine)}>Restart</button></div>
  )
  return <p className="engine">Starting up…<small>This takes a moment</small></p>
}
