import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import type { AppState, GalleryItem } from '../../shared/types'

export type Page = 'create' | 'discover' | 'models' | 'gallery' | 'settings'

export interface Shell {
  state: AppState
  go(page: Page): void
  /** Runs something and shows its error, if any, at the bottom of the window. */
  attempt(work: () => Promise<unknown>): Promise<void>
  say(message: string): void
  /** Opens Create with these settings filled in. */
  reuse(item: GalleryItem): void
  startFrom(item: GalleryItem): void
  useModel(id: string): void
}
export const ShellContext = createContext<Shell>(null!)
export const useShell = () => useContext(ShellContext)

export function Dialog({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className={wide ? 'dialog wide' : 'dialog'} aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button className="quiet" onClick={onClose}>Close</button></header>
        {children}
      </div>
    </dialog>
  )
}

export function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange(value: T): void }) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} onClick={() => onChange(option.value)}>{option.icon}{option.label}</button>
      ))}
    </div>
  )
}

export function Slider({ label, value, min, max, step, onChange, hint, format = String }: { label: string; value: number; min: number; max: number; step: number; onChange(value: number): void; hint?: string; format?(value: number): string }) {
  return (
    <label className="slider">
      <span>{label}<span className="value">{format(value)}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {hint && <small>{hint}</small>}
    </label>
  )
}

export const Bar = ({ value, label }: { value?: number; label: string }) => <progress aria-label={label} {...(value === undefined ? {} : { value })} max={1} />

export function Picture({ item, controls }: { item: GalleryItem; controls?: boolean }) {
  return item.media === 'video'
    ? <video src={item.url} loop muted autoPlay={controls} controls={controls} onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => { if (!controls) e.currentTarget.pause() }} aria-label={item.request.prompt} />
    : <img src={item.url} alt={item.request.prompt} loading="lazy" />
}
