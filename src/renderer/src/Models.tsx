import { useState } from 'react'
import { FAMILIES } from '../../core/families'
import type { DownloadItem, FamilyId, LibraryModel, ModelKind, SiteId } from '../../shared/types'
import { api, bytes, duration, useLoaded } from './api'
import { Bar, Dialog, useShell } from './ui'

const GROUPS: { title: string; kinds: ModelKind[]; note?: string }[] = [
  { title: 'Models', kinds: ['checkpoint', 'diffusion_model'] }, { title: 'Add-ons', kinds: ['lora', 'embedding'] },
  { title: 'Helper files', kinds: ['text_encoder', 'vae', 'clip_vision', 'upscaler', 'detector'], note: 'Shared parts that your models and the picture tools use behind the scenes.' },
  { title: 'Other', kinds: ['controlnet', 'unknown'], note: 'Not used by easy mode, but available in the advanced ComfyUI view.' }
]

export function Models() {
  const { state, attempt, go } = useShell()
  const [models, refresh] = useLoaded(api.models, ['models'], [])
  const [removing, setRemoving] = useState<LibraryModel>()
  const active = state.downloads.filter((d) => d.status !== 'done')
  return (
    <div className="page">
      <header className="page-head"><h1>My models</h1><button onClick={() => void attempt(async () => { await api.importModel(); refresh() })}>Add a file from this computer</button></header>
      {active.length > 0 && <section><h2>Downloads</h2><ul className="files">{active.map((d) => <DownloadRow key={d.id} item={d} />)}</ul></section>}
      {models.length === 0 && active.length === 0 && <p className="empty">Nothing here yet. <button className="link" onClick={() => go('discover')}>Find a model</button></p>}
      {GROUPS.map(({ title, kinds, note }) => {
        const group = models.filter((m) => kinds.includes(m.kind))
        return group.length > 0 && <section key={title}><h2>{title}</h2>{note && <p className="hint">{note}</p>}
          <ul className="files">{group.map((m) => <ModelRow key={m.id} model={m} onRemove={() => setRemoving(m)} onChanged={refresh} />)}</ul></section>
      })}
      {removing && <Dialog title={`Delete ${removing.title}?`} onClose={() => setRemoving(undefined)}>
        <p>This frees {bytes(removing.size)}. Pictures you made with it stay. You can download it again later.</p>
        <div className="actions"><button className="danger" onClick={() => void attempt(async () => { await api.deleteModel(removing.id); setRemoving(undefined); refresh() })}>Delete</button><button onClick={() => setRemoving(undefined)}>Keep it</button></div>
      </Dialog>}
    </div>
  )
}

function ModelRow({ model, onRemove, onChanged }: { model: LibraryModel; onRemove(): void; onChanged(): void }) {
  const { attempt, useModel, state } = useShell()
  const main = model.kind === 'checkpoint' || model.kind === 'diffusion_model'
  const fetching = state.downloads.some((d) => d.helperFor && d.status !== 'done')
  return (
    <li>
      {model.previewUrl && <img src={model.previewUrl} alt="" />}
      <div>
        <strong>{model.title}</strong>
        <small>{[model.familyLabel ?? model.baseModel, bytes(model.size), model.external && 'in a folder you added'].filter(Boolean).join(', ')}</small>
        {model.problem && <small className="warn">{model.problem}</small>}
        {!model.problem && model.missingHelpers.length > 0 && <small className="warn">Needs {model.missingHelpers.map((h) => h.label).join(' and ')} ({bytes(model.missingHelpers.reduce((s, h) => s + h.size, 0))})</small>}
        {main && !model.family && <label className="inline">Type <select value="" onChange={(e) => void attempt(async () => { await api.setFamily(model.id, e.target.value as FamilyId); onChanged() })}>
          <option value="" disabled>Choose…</option>{(Object.keys(FAMILIES) as FamilyId[]).map((id) => <option key={id} value={id}>{FAMILIES[id].label}</option>)}</select></label>}
      </div>
      <div className="actions">
        {model.usable && <button onClick={() => useModel(model.id)}>Use</button>}
        {!model.problem && model.missingHelpers.length > 0 && <button disabled={fetching} onClick={() => void attempt(() => api.installHelpers(model.id))}>{fetching ? 'Getting them…' : 'Get them'}</button>}
        <button className="quiet" onClick={() => void attempt(() => api.showInFolder({ model: model.id }))}>Show file</button>
        {!model.external && <button className="quiet" onClick={onRemove}>Delete</button>}
      </div>
    </li>
  )
}

function DownloadRow({ item }: { item: DownloadItem }) {
  const { attempt } = useShell()
  const busy = item.status === 'downloading' || item.status === 'queued'
  return (
    <li>
      <div className="grow">
        <strong>{item.file.title}</strong>
        {item.helperFor && <small>Needed by {item.helperFor}</small>}
        {item.status !== 'error' && <Bar label={item.file.title} value={item.status === 'checking' ? undefined : item.total ? item.received / item.total : 0} />}
        <small className={item.status === 'error' ? 'warn' : ''}>{
          item.status === 'error' ? item.error : item.status === 'checking' ? 'Checking the file…' : item.status === 'queued' ? 'Waiting for its turn' : item.status === 'paused' ? `Paused at ${bytes(item.received) || '0 MB'} of ${bytes(item.total)}`
          : `${bytes(item.received) || '0 MB'} of ${bytes(item.total)}${item.speed ? `, ${bytes(item.speed)}/s, ${duration((item.total - item.received) / item.speed)}` : ''}`}</small>
        {item.needsToken && <TokenField site={item.needsToken} pageUrl={item.file.pageUrl} />}
      </div>
      <div className="actions">
        {busy && <button onClick={() => void attempt(() => api.pauseDownload(item.id))}>Pause</button>}
        {(item.status === 'paused' || item.status === 'error') && <button onClick={() => void attempt(() => api.resumeDownload(item.id))}>{item.status === 'error' ? 'Try again' : 'Resume'}</button>}
        {item.status !== 'checking' && <button className="quiet" onClick={() => void attempt(() => api.removeDownload(item.id))}>Cancel</button>}
      </div>
    </li>
  )
}

const KEY_PAGES: Record<SiteId, string> = { civitai: 'https://civitai.com/user/account', huggingface: 'https://huggingface.co/settings/tokens' }

export function TokenField({ site, pageUrl }: { site: SiteId; pageUrl?: string }) {
  const { attempt, state, say } = useShell()
  const [value, setValue] = useState('')
  const name = site === 'civitai' ? 'Civitai' : 'Hugging Face'
  const saved = site === 'civitai' ? state.settings.hasCivitaiToken : state.settings.hasHuggingfaceToken
  return (
    <form className="token" onSubmit={(e) => { e.preventDefault(); void attempt(async () => { await api.setToken(site, value); setValue(''); say(value ? `${name} key saved.` : `${name} key removed.`) }) }}>
      <label className="field">{name} key<input type="password" autoComplete="off" value={value} placeholder={saved ? 'Saved. Paste a new one to replace it' : 'Paste your key'} onChange={(e) => setValue(e.target.value)} /></label>
      <button disabled={!value && !saved}>{!value && saved ? 'Remove' : 'Save'}</button>
      <button type="button" className="link" onClick={() => void attempt(() => api.openExternal(KEY_PAGES[site]))}>Get a free key</button>
      {pageUrl && site === 'huggingface' && <button type="button" className="link" onClick={() => void attempt(() => api.openExternal(pageUrl))}>Open the model's page</button>}
    </form>
  )
}
