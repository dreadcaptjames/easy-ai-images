import { useState } from 'react'
import type { GalleryItem } from '../../shared/types'
import { api, useLoaded } from './api'
import { Dialog, ImproveButtons, Picture, sizeOf, toolNames, useShell } from './ui'

export function Gallery() {
  const { attempt, reuse, startFrom, go } = useShell()
  const [items] = useLoaded(api.gallery, ['gallery'], [])
  const [filter, setFilter] = useState('')
  const [open, setOpen] = useState<GalleryItem>()
  const [limit, setLimit] = useState(60)
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const found = items.filter((i) => words.every((w) => `${i.request.prompt} ${i.modelTitle}`.toLowerCase().includes(w)))
  const step = (by: number) => { const next = open && found[found.findIndex((i) => i.id === open.id) + by]; if (next) setOpen(next) }
  return (
    <div className="page">
      <header className="page-head"><h1>Gallery</h1>
        {items.length > 0 && <input type="search" aria-label="Search your pictures" placeholder="Search your pictures" value={filter} onChange={(e) => setFilter(e.target.value)} />}
        <button onClick={() => void attempt(() => api.showInFolder('data'))}>Open folder</button></header>
      {items.length === 0 && <p className="empty">Everything you make is kept here. <button className="link" onClick={() => go('create')}>Make something</button></p>}
      {items.length > 0 && found.length === 0 && <p className="empty">No picture matches that.</p>}
      <div className="grid">{found.slice(0, limit).map((item) => <button key={item.id} onClick={() => setOpen(item)}><Picture item={item} /></button>)}</div>
      {found.length > limit && <button onClick={() => setLimit(limit + 60)}>Show more</button>}
      {open && <Dialog title={open.media === 'video' ? 'Video' : 'Picture'} onClose={() => setOpen(undefined)} wide>
        <div className="viewer" onKeyDown={(e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1) }}>
          <Picture item={open} controls />
          <div>
            <p className="pre">{open.request.prompt}</p>
            <dl className="info"><dt>Model</dt><dd>{open.modelTitle}</dd><dt>Size</dt><dd>{sizeOf(open).width} × {sizeOf(open).height}</dd>{open.tools && <><dt>Changes</dt><dd>{toolNames(open.tools)}</dd></>}<dt>Steps</dt><dd>{open.request.steps}</dd><dt>Seed</dt><dd>{open.request.seed}</dd><dt>Made</dt><dd>{new Date(open.createdAt).toLocaleString()}</dd></dl>
            <div className="actions">
              <button className="primary" onClick={() => reuse(open)}>Use these settings</button>
              {open.media === 'image' && <button onClick={() => startFrom(open)}>Start from this picture</button>}
              <ImproveButtons item={open} />
              <button onClick={() => void attempt(() => api.showInFolder({ gallery: open.id }))}>Show file</button>
              <button className="danger" onClick={() => void attempt(async () => { await api.deleteGalleryItem(open.id); setOpen(undefined) })}>Delete</button>
            </div>
            <div className="actions"><button className="quiet" onClick={() => step(-1)}>Newer</button><button className="quiet" onClick={() => step(1)}>Older</button></div>
          </div>
        </div>
      </Dialog>}
    </div>
  )
}
