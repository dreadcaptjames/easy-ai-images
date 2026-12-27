import { useEffect, useRef, useState } from 'react'
import { FAMILIES } from '../../core/families'
import type { FamilyId, Inspection, ModelDetails, RemoteFile, SearchHit, SearchQuery, SiteId } from '../../shared/types'
import { api, bytes, count, useLoaded } from './api'
import { Starters } from './Create'
import { Choice, Dialog, useShell } from './ui'

export function Discover() {
  const { state } = useShell()
  const [query, setQuery] = useState<SearchQuery>({ site: 'civitai', text: '', type: 'model', sort: 'popular' })
  const [text, setText] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [cursor, setCursor] = useState<string>()
  const [status, setStatus] = useState<'loading' | 'idle' | { error: string }>('loading')
  const [open, setOpen] = useState<SearchHit>()
  const turn = useRef(0)

  const load = async (next?: string) => {
    const mine = ++turn.current
    setStatus('loading')
    if (!next) setHits([])
    try {
      let at = next
      let found: SearchHit[] = []
      // A page can come back empty once unusable results are left out, so look a little further.
      for (let tries = 0; tries < 4; tries++) {
        const page = await api.search({ ...query, cursor: at })
        if (mine !== turn.current) return
        found = [...found, ...page.hits]
        at = page.cursor
        if (found.length >= 8 || !at) break
      }
      setHits((old) => { const all = next ? [...old, ...found] : found; return all.filter((h, i) => all.findIndex((o) => o.id === h.id) === i) })
      setCursor(at)
      setStatus('idle')
    } catch (error) {
      if (mine === turn.current) setStatus({ error: (error as Error).message })
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [query, state.settings.showMature])
  const change = (patch: Partial<SearchQuery>) => setQuery({ ...query, text, ...patch })

  return (
    <div className="page">
      <h1>Find models</h1>
      <details className="picks"><summary>Our picks, ready to go</summary><Starters /></details>
      <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); change({}) }}>
        <Choice<SiteId> label="Site" value={query.site} onChange={(site) => change({ site })} options={[{ value: 'civitai', label: 'Civitai' }, { value: 'huggingface', label: 'Hugging Face' }]} />
        <input type="search" aria-label="Search" placeholder="Search by name or style" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="primary">Search</button>
      </form>
      <div className="filters">
        <Choice label="Looking for" value={query.type} onChange={(type) => change({ type })} options={[{ value: 'model', label: 'Models' }, { value: 'lora', label: 'Add-ons' }]} />
        <label>Works with <select value={query.family ?? ''} onChange={(e) => change({ family: (e.target.value || undefined) as FamilyId | undefined })}>
          <option value="">Anything</option>{(Object.keys(FAMILIES) as FamilyId[]).map((id) => <option key={id} value={id}>{FAMILIES[id].label}</option>)}
        </select></label>
        <label>Show first <select value={query.sort} onChange={(e) => change({ sort: e.target.value as SearchQuery['sort'] })}><option value="popular">Most popular</option><option value="newest">Newest</option></select></label>
      </div>
      {query.type === 'lora' && <p className="hint">Add-ons (also called LoRAs) teach a model a style, character or object. Each one only works with the kind of model it was made for.</p>}
      <ul className="cards">
        {hits.map((hit) => (
          <li key={`${hit.site}${hit.id}`}><button onClick={() => setOpen(hit)}>
            <Preview hit={hit} />
            <strong>{hit.title}</strong>
            <small>{[hit.baseModel, hit.author, hit.downloads !== undefined && `${count(hit.downloads)} downloads`].filter(Boolean).join(', ')}</small>
          </button></li>
        ))}
      </ul>
      {status === 'loading' && <p role="status">Searching…</p>}
      {typeof status === 'object' && <div className="problem" role="alert"><strong>Search didn't work</strong><p>{status.error}</p><button onClick={() => void load()}>Try again</button></div>}
      {status === 'idle' && hits.length === 0 && <p className="empty">Nothing found. Try fewer words, or the other site.</p>}
      {status === 'idle' && cursor && <button onClick={() => void load(cursor)}>Show more</button>}
      {open && <Details hit={open} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

function Preview({ hit }: { hit: SearchHit }) {
  const [broken, setBroken] = useState(false)
  if (!hit.previewUrl || broken) return <span className="preview none" aria-hidden="true">{hit.title.slice(0, 1).toUpperCase()}</span>
  return hit.previewIsVideo
    ? <video className="preview" src={hit.previewUrl} muted loop onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} onError={() => setBroken(true)} />
    : <img className="preview" src={hit.previewUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
}

function Details({ hit, onClose }: { hit: SearchHit; onClose(): void }) {
  const { attempt } = useShell()
  const [details, setDetails] = useState<ModelDetails>()
  const [error, setError] = useState<string>()
  const [all, setAll] = useState(false)
  useEffect(() => { api.details(hit).then(setDetails, (e: Error) => setError(e.message)) }, [hit])
  const files = details?.files ?? []
  return (
    <Dialog title={hit.title} onClose={onClose} wide>
      <p className="byline">{hit.author && `By ${hit.author}. `}<button className="link" onClick={() => void attempt(() => api.openExternal(hit.pageUrl))}>Open its page</button></p>
      {hit.gated && <p className="hint">The makers of this model ask you to accept their terms on Hugging Face first, and to add your Hugging Face key in Settings.</p>}
      {error && <div className="problem" role="alert"><p>{error}</p></div>}
      {!details && !error && <p role="status">Loading…</p>}
      {details && <>
        {details.images.length > 0 && <div className="samples">{details.images.map((url) => <img key={url} src={url} alt="" loading="lazy" onError={(e) => { e.currentTarget.hidden = true }} />)}</div>}
        <h3>Downloads</h3>
        {files.length === 0 && <p>This page has no files that can be used directly.</p>}
        <ul className="files">{(all ? files : files.slice(0, 4)).map((file) => <FileRow key={file.key} file={file} />)}</ul>
        {!all && files.length > 4 && <button onClick={() => setAll(true)}>Show {files.length - 4} more files</button>}
        {details.description && <><h3>About</h3><p className="pre">{details.description}</p></>}
      </>}
    </Dialog>
  )
}

function FileRow({ file }: { file: RemoteFile }) {
  const { state, attempt, say } = useShell()
  const [models] = useLoaded(api.models, ['models'], [])
  const [look, setLook] = useState<Inspection | 'looking' | 'unknown'>('looking')
  const [sure, setSure] = useState(false)
  useEffect(() => { api.inspect(file).then(setLook, () => setLook('unknown')) }, [file])
  const download = state.downloads.find((d) => d.file.key === file.key && d.status !== 'done')
  const have = models.some((m) => m.filename === file.filename && Math.abs(m.size - file.size) < 2048)
  const extra = typeof look === 'object' ? look.helpers.reduce((sum, h) => sum + h.size, 0) : 0
  const risky = file.unsafeFormat || file.scanWarning
  const get = () => attempt(async () => {
    if (risky && !sure) return setSure(true)
    await api.download(file)
    say(`Downloading ${file.title}. You can keep using the app.`)
  })
  return (
    <li>
      <div>
        <strong>{file.label || file.filename}</strong>
        <small>{[bytes(file.size), file.baseModel ?? (typeof look === 'object' ? look.familyLabel : undefined), file.label !== file.filename && file.filename].filter(Boolean).join(', ')}</small>
        {look === 'looking' && <small>Checking whether it will work here…</small>}
        {look === 'unknown' && <small>Couldn't check this file ahead of time. It will be checked after the download.</small>}
        {typeof look === 'object' && look.problem && <small className="warn">{look.problem}</small>}
        {typeof look === 'object' && look.info?.kind === 'lora' && <small>Add-on for {look.familyLabel ?? 'an unknown kind of model'}</small>}
        {extra > 0 && <small>Also gets {(look as Inspection).helpers.length} helper file{(look as Inspection).helpers.length > 1 ? 's' : ''} it needs ({bytes(extra)})</small>}
        {risky && <small className="warn">{file.scanWarning ?? 'This is an older file format that can hide harmful code. Only get it from someone you trust.'}</small>}
      </div>
      <button className={risky && sure ? 'danger' : ''} disabled={have || Boolean(download)} onClick={() => void get()}>{have ? 'Installed' : download ? 'Downloading…' : risky && sure ? 'Download anyway' : 'Download'}</button>
    </li>
  )
}
