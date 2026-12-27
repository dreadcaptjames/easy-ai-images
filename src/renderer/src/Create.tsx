import { useEffect, useMemo, useRef, useState } from 'react'
import { loraFits } from '../../core/families'
import type { GalleryItem, GenDefaults, GenRequest, Job, LibraryModel } from '../../shared/types'
import { api, useLoaded } from './api'
import { Bar, Choice, ImproveButtons, Picture, Slider, useShell } from './ui'

export interface Prefill { key: number; request?: Partial<GenRequest>; startImage?: { name: string; url: string } }

const SHAPES = [
  { value: 'square', label: 'Square', ratio: 1 }, { value: 'portrait', label: 'Portrait', ratio: 2 / 3 }, { value: 'landscape', label: 'Landscape', ratio: 3 / 2 },
  { value: 'tall', label: 'Tall', ratio: 9 / 16 }, { value: 'wide', label: 'Wide', ratio: 16 / 9 }
] as const
type Shape = (typeof SHAPES)[number]['value']
type Quality = 'quick' | 'normal' | 'best'

const SAMPLERS = ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'dpmpp_sde', 'res_multistep', 'uni_pc', 'lcm', 'heun', 'ddim']
const SCHEDULERS = ['simple', 'normal', 'karras', 'sgm_uniform', 'beta', 'exponential', 'ddim_uniform', 'linear_quadratic', 'kl_optimal']

export function sizeFor(shape: Shape, { area, multiple }: GenDefaults): [number, number] {
  const ratio = SHAPES.find((s) => s.value === shape)!.ratio
  const snap = (n: number) => Math.round(n / multiple) * multiple
  return [snap(Math.sqrt(area * ratio)), snap(Math.sqrt(area / ratio))]
}

/** Fields left undefined follow whatever the chosen model likes best. */
interface Expert { width?: number; height?: number; steps?: number; cfg?: number; sampler?: string; scheduler?: string; seed?: number }

const remembered = (() => { try { return JSON.parse(localStorage.getItem('create') ?? '{}') } catch { return {} } })() as { modelId?: string; prompt?: string; negative?: string }

export function Create({ prefill, visible }: { prefill?: Prefill; visible: boolean }) {
  const { state, attempt, go, say } = useShell()
  const [models] = useLoaded(api.models, ['models'], [])
  const [modelId, setModelId] = useState(remembered.modelId ?? '')
  const [prompt, setPrompt] = useState(remembered.prompt ?? '')
  const [negative, setNegative] = useState(remembered.negative ?? '')
  const [shape, setShape] = useState<Shape>('square')
  const [quality, setQuality] = useState<Quality>('normal')
  const [count, setCount] = useState(1)
  const [seconds, setSeconds] = useState(3)
  const [start, setStart] = useState<{ name: string; url: string }>()
  const [imageMode, setImageMode] = useState<'remix' | 'edit'>('remix')
  const [strength, setStrength] = useState(0.6)
  const [loras, setLoras] = useState<{ id: string; strength: number }[]>([])
  const [expert, setExpert] = useState<Expert>({})
  const [shown, setShown] = useState<string>()

  const usable = models.filter((m) => m.usable)
  const waiting = models.filter((m) => !m.usable && !m.problem && m.missingHelpers.length)
  const model = usable.find((m) => m.id === modelId) ?? usable[0]
  const defaults = model?.defaults

  useEffect(() => { localStorage.setItem('create', JSON.stringify({ modelId, prompt, negative })) }, [modelId, prompt, negative])
  useEffect(() => {
    if (!prefill) return
    const { request, startImage } = prefill
    setShown(undefined)
    if (startImage) setStart(startImage)
    if (request?.modelId) setModelId(request.modelId)
    if (request?.prompt === undefined) return
    setPrompt(request.prompt)
    setNegative(request.negative ?? '')
    setCount(request.count ?? 1)
    setLoras(request.loras ?? [])
    setStart(request.startImage ? { name: request.startImage, url: `easyai://input/${request.startImage}` } : undefined)
    setImageMode(request.imageMode ?? 'remix')
    setStrength(request.strength ?? 0.6)
    if (request.seconds) setSeconds(request.seconds)
    const { width, height, steps, cfg, sampler, scheduler, seed } = request
    setExpert({ width, height, steps, cfg, sampler, scheduler, seed })
  }, [prefill?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const fitting = useMemo(() => models.filter((m) => m.kind === 'lora' && loraFits(m.family, model?.family)), [models, model?.family])
  const activeLoras = loras.filter((l) => fitting.some((m) => m.id === l.id))
  const editing = Boolean(start && model?.canEdit && imageMode === 'edit')

  const settings = defaults && (() => {
    const [width, height] = sizeFor(shape, defaults)
    const factor = model.distilled ? 1 : { quick: 0.6, normal: 1, best: 1.6 }[quality]
    return {
      width: expert.width ?? width, height: expert.height ?? height, steps: expert.steps ?? Math.max(1, Math.round(defaults.steps * factor)),
      cfg: expert.cfg ?? defaults.cfg, sampler: expert.sampler ?? defaults.sampler, scheduler: expert.scheduler ?? defaults.scheduler
    }
  })()
  const blocked = !model ? 'Get a model first' : model.needsStartImage && !start ? 'Add a start picture first' : !prompt.trim() && !start ? 'Describe what you want first' : undefined

  const submit = () => {
    if (blocked || !model || !settings) return blocked && say(blocked)
    setShown(undefined)
    void attempt(() => api.generate({
      ...settings, modelId: model.id, prompt, negative, count, loras: activeLoras, startImage: model.canStartFromImage ? start?.name : undefined,
      imageMode: editing ? 'edit' : 'remix', strength, seconds, seed: expert.seed ?? Math.floor(Math.random() * 2 ** 32)
    }))
  }

  if (models.length === 0 || !model) return <NoModels waiting={waiting} onFind={() => go('discover')} />

  return (
    <div className="create">
      <form className="controls" onSubmit={(e) => { e.preventDefault(); submit() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit() } }}>
        <div className="controls-scroll">
          <label className="field">Model
            <select value={model.id} onChange={(e) => { setModelId(e.target.value); setExpert({}) }}>
              {(['image', 'video'] as const).map((media) => {
                const group = usable.filter((m) => m.media === media)
                return group.length > 0 && <optgroup key={media} label={media === 'image' ? 'Pictures' : 'Video'}>{group.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</optgroup>
              })}
            </select>
            <small>{model.familyLabel}{model.media === 'video' ? ', makes video' : ''}</small>
          </label>

          <label className="field">{editing ? 'What should change?' : 'What do you want to see?'}
            <textarea rows={6} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={editing ? 'Make it winter, with snow on the roof' : 'A lighthouse on a cliff at dusk, waves crashing below, oil painting'} />
          </label>
          {model.triggerWords.length > 0 && <Triggers words={model.triggerWords} prompt={prompt} onAdd={setPrompt} />}

          {model.canStartFromImage && (
            <StartPicture start={start} onChange={setStart} required={Boolean(model.needsStartImage)}>
              {model.media === 'image' && model.canEdit && <Choice<'remix' | 'edit'> label="How to use it" value={imageMode} onChange={setImageMode} options={[{ value: 'remix', label: 'Repaint it' }, { value: 'edit', label: 'Edit by instruction' }]} />}
              {model.media === 'image' && !editing && <Slider label="How much to change" value={strength} min={0.1} max={1} step={0.05} onChange={setStrength} format={(v) => `${Math.round(v * 100)}%`} />}
            </StartPicture>
          )}

          <fieldset><legend>Shape</legend>
            <Choice label="Shape" value={expert.width ? ('' as Shape) : shape} onChange={(value) => { setShape(value); setExpert({ ...expert, width: undefined, height: undefined }) }}
              options={SHAPES.map(({ value, label, ratio }) => ({ value, label, icon: <i className="shape" style={{ width: 16 * Math.min(1, ratio), height: 16 * Math.min(1, 1 / ratio) }} /> }))} />
          </fieldset>

          {!model.distilled && <fieldset><legend>Quality</legend>
            <Choice label="Quality" value={expert.steps ? ('' as Quality) : quality} onChange={(value) => { setQuality(value); setExpert({ ...expert, steps: undefined }) }}
              options={[{ value: 'quick', label: 'Quick' }, { value: 'normal', label: 'Normal' }, { value: 'best', label: 'Best' }]} />
          </fieldset>}

          {model.media === 'video'
            ? <Slider label="Length" value={seconds} min={1} max={defaults!.maxSeconds ?? 5} step={0.5} onChange={setSeconds} format={(v) => `${v} seconds`} />
            : <fieldset><legend>How many</legend><Choice<number> label="How many" value={count} onChange={setCount} options={[1, 2, 4].map((value) => ({ value, label: String(value) }))} /></fieldset>}

          {fitting.length > 0 && <AddOns choices={fitting} active={activeLoras} onChange={setLoras} prompt={prompt} onPrompt={setPrompt} />}

          <details className="expert"><summary>Advanced</summary>
            {model.usesNegative && <label className="field">Things to avoid
              <textarea rows={2} value={negative} onChange={(e) => setNegative(e.target.value)} placeholder="blurry, text, watermark" />
              {settings!.cfg <= 1 && <small>This model ignores this unless you raise the prompt strength above 1.</small>}
            </label>}
            <div className="pair">
              <NumberField label="Width" value={settings!.width} step={defaults!.multiple} onChange={(width) => setExpert({ ...expert, width, height: expert.height ?? settings!.height })} />
              <NumberField label="Height" value={settings!.height} step={defaults!.multiple} onChange={(height) => setExpert({ ...expert, height, width: expert.width ?? settings!.width })} />
            </div>
            <Slider label="Steps" value={settings!.steps} min={1} max={60} step={1} onChange={(steps) => setExpert({ ...expert, steps })} />
            <Slider label="Prompt strength" value={settings!.cfg} min={1} max={15} step={0.5} onChange={(cfg) => setExpert({ ...expert, cfg })} />
            <div className="pair">
              <label className="field">Sampler<select value={settings!.sampler} onChange={(e) => setExpert({ ...expert, sampler: e.target.value })}>{SAMPLERS.map((s) => <option key={s}>{s}</option>)}</select></label>
              <label className="field">Schedule<select value={settings!.scheduler} onChange={(e) => setExpert({ ...expert, scheduler: e.target.value })}>{SCHEDULERS.map((s) => <option key={s}>{s}</option>)}</select></label>
            </div>
            <label className="field">Seed
              <input type="number" min={0} value={expert.seed ?? ''} placeholder="New every time" onChange={(e) => setExpert({ ...expert, seed: e.target.value === '' ? undefined : Number(e.target.value) })} />
              <small>The same seed and settings give the same picture.</small>
            </label>
            {Object.values(expert).some((v) => v !== undefined) && <button type="button" onClick={() => setExpert({})}>Back to the model's own settings</button>}
          </details>
        </div>
        <div className="submit"><button className="primary big" type="submit" disabled={Boolean(blocked)} title="Ctrl+Enter">{state.jobs.some((j) => j.status === 'running') ? 'Add to queue' : 'Create'}</button>
          {blocked && <small>{blocked}</small>}</div>
      </form>
      <Stage shown={shown} onShow={setShown} visible={visible} />
    </div>
  )
}

function Stage({ shown, onShow, visible }: { shown?: string; onShow(id?: string): void; visible: boolean }) {
  const { state, attempt, reuse, startFrom } = useShell()
  const [items] = useLoaded(api.gallery, ['gallery'], [])
  const running = state.jobs.find((j) => j.status === 'running')
  const queued = state.jobs.filter((j) => j.status === 'waiting')
  const latest = state.jobs.filter((j) => j.status !== 'waiting' && j.status !== 'running')[0]
  const failed = !running && latest?.status === 'error' ? latest : undefined
  const item: GalleryItem | undefined = shown ? items.find((i) => i.id === shown) : items[0]
  const showJob = !shown && running

  return (
    <section className="stage" aria-label="Result">
      <div className="stage-main">
        {showJob ? <Running job={running} /> : failed && !shown ? <Failure job={failed} /> : item && visible
          ? <figure><Picture item={item} controls /><figcaption>
              <button onClick={() => reuse(item)}>Use these settings</button>
              {item.media === 'image' && <button onClick={() => startFrom(item)}>Start from this picture</button>}
              <ImproveButtons item={item} />
              <button onClick={() => void attempt(() => api.showInFolder({ gallery: item.id }))}>Show file</button>
            </figcaption></figure>
          : <p className="empty">{state.engine.phase === 'ready' ? 'Your picture will appear here.' : 'Starting the image engine. You can already write your description.'}</p>}
      </div>
      {(items.length > 0 || queued.length > 0) && (
        <div className="strip" aria-label="Recent">
          {queued.map((job) => <div key={job.id} className="tile waiting"><span>Waiting</span><button onClick={() => void attempt(() => api.cancelJob(job.id))}>Cancel</button></div>)}
          {running && <button className="tile working" aria-current={!shown} onClick={() => onShow(undefined)}>{running.source || running.preview ? <img src={running.source?.url ?? running.preview} alt="" /> : null}<span>{Math.round(running.progress * 100)}%</span></button>}
          {items.slice(0, 24).map((i) => <button key={i.id} className="tile" aria-current={i === item && !showJob} onClick={() => onShow(i.id)}><Picture item={i} /></button>)}
        </div>
      )}
    </section>
  )
}

function Running({ job }: { job: Job }) {
  const { attempt } = useShell()
  const started = useRef<{ id: string; at: number; from: number }>(undefined)
  if (job.progress > 0 && started.current?.id !== job.id) started.current = { id: job.id, at: Date.now(), from: job.progress }
  const pace = started.current?.id === job.id ? (Date.now() - started.current.at) / Math.max(0.001, job.progress - started.current.from) : 0
  const left = pace && job.progress < 1 && job.progress > started.current!.from ? Math.ceil((pace * (1 - job.progress)) / 1000) : undefined
  // A tool shows the picture it is working on; its own previews would be of a single face, or nothing.
  const picture = job.source?.url ?? job.preview
  return (
    <div className="running">
      <div className="frame" style={{ aspectRatio: `${job.request.width} / ${job.request.height}` }}>{picture && <img src={picture} alt="Preview of the picture being made" />}</div>
      <p><strong>{job.stage}</strong>{left ? <span>{left > 90 ? `about ${Math.round(left / 60)} min left` : `about ${left} seconds left`}</span> : null}</p>
      <Bar label="Progress" value={job.progress || undefined} />
      <button onClick={() => void attempt(() => api.cancelJob(job.id))}>Stop</button>
    </div>
  )
}

function Failure({ job }: { job: Job }) {
  return (
    <div className="problem" role="alert"><strong>That didn't work</strong><p>{job.error}</p>
      {job.errorDetail && <details><summary>Technical details</summary><pre className="log">{job.errorDetail}</pre></details>}</div>
  )
}

function Triggers({ words, prompt, onAdd }: { words: string[]; prompt: string; onAdd(prompt: string): void }) {
  const missing = words.filter((w) => !prompt.toLowerCase().includes(w.toLowerCase())).slice(0, 8)
  if (!missing.length) return null
  return <div className="triggers"><small>Words this was trained to react to:</small>{missing.map((w) => <button type="button" key={w} onClick={() => onAdd(prompt.trim() ? `${prompt.trim()}, ${w}` : w)}>{w.length > 40 ? `${w.slice(0, 40)}…` : w}</button>)}</div>
}

function AddOns({ choices, active, onChange, prompt, onPrompt }: { choices: LibraryModel[]; active: { id: string; strength: number }[]; onChange(next: { id: string; strength: number }[]): void; prompt: string; onPrompt(p: string): void }) {
  const unused = choices.filter((c) => !active.some((a) => a.id === c.id))
  return (
    <fieldset><legend>Add-ons</legend>
      {active.map((a) => {
        const lora = choices.find((c) => c.id === a.id)!
        return <div className="addon" key={a.id}>
          <Slider label={lora.title} value={a.strength} min={0} max={2} step={0.05} onChange={(strength) => onChange(active.map((x) => (x.id === a.id ? { ...x, strength } : x)))} format={(v) => `${Math.round(v * 100)}%`} />
          <button type="button" className="quiet" onClick={() => onChange(active.filter((x) => x.id !== a.id))}>Remove</button>
          {lora.triggerWords.length > 0 && <Triggers words={lora.triggerWords} prompt={prompt} onAdd={onPrompt} />}
        </div>
      })}
      {unused.length > 0 && <select aria-label="Add an add-on" value="" onChange={(e) => onChange([...active, { id: e.target.value, strength: 1 }])}>
        <option value="" disabled>Add a style or character…</option>{unused.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>}
    </fieldset>
  )
}

function StartPicture({ start, onChange, required, children }: { start?: { name: string; url: string }; onChange(start?: { name: string; url: string }): void; required: boolean; children: React.ReactNode }) {
  const { attempt } = useShell()
  const [over, setOver] = useState(false)
  const drop = (file?: File) => file && attempt(async () => onChange(await api.importImage(file.name, new Uint8Array(await file.arrayBuffer()))))
  return (
    <fieldset className="start" data-over={over} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void drop(e.dataTransfer.files[0]) }}>
      <legend>Start picture{required ? '' : ' (optional)'}</legend>
      {start ? <><div className="start-row"><img src={start.url} alt="Start picture" /><button type="button" onClick={() => onChange(undefined)}>Remove</button></div>{children}</>
        : <button type="button" className="drop" onClick={() => void attempt(async () => { const image = await api.chooseImage(); if (image) onChange(image) })}>Choose a picture, or drop one here</button>}
    </fieldset>
  )
}

function NumberField({ label, value, step, onChange }: { label: string; value: number; step: number; onChange(value: number): void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => { const n = Number(text); if (n >= 128 && n <= 4096) onChange(Math.round(n / step) * step); else setText(String(value)) }
  return <label className="field">{label}<input type="number" min={128} max={4096} step={step} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} /></label>
}

function NoModels({ waiting, onFind }: { waiting: LibraryModel[]; onFind(): void }) {
  const { state } = useShell()
  const downloading = state.downloads.some((d) => d.status !== 'done')
  return (
    <div className="page"><h1>{downloading || waiting.length ? 'Your model is on its way' : 'Pick your first model'}</h1>
      <p>{downloading || waiting.length ? 'You can start creating as soon as everything is downloaded.' : 'A model is what actually paints. Each has its own style and strengths, and you can add as many as you like.'}</p>
      <Starters />
      <p>Or <button className="link" onClick={onFind}>search thousands more on Civitai and Hugging Face</button>.</p>
    </div>
  )
}

export function Starters() {
  const { state, attempt } = useShell()
  const [starters, refresh] = useLoaded(api.starters, ['models', 'downloads'], [])
  const vram = state.hardware.vendor === 'cpu' ? 0 : state.hardware.vramGb
  return (
    <ul className="starters">
      {starters.map((s) => {
        const tight = vram !== undefined && s.minVramGb > vram
        return <li key={s.id}>
          <h3>{s.title}{s.recommended && <em>Best for your computer</em>}</h3>
          <p>{s.blurb}</p>
          <small>{s.media === 'video' ? 'Video' : 'Pictures'}, {(s.totalSize / 1e9).toFixed(1)} GB{tight ? `. Made for ${s.minVramGb} GB graphics cards, so it will be slow here` : ''}</small>
          <button className={s.recommended ? 'primary' : ''} disabled={s.installed || s.installing} onClick={() => void attempt(async () => { await api.installStarter(s.id); refresh() })}>{s.installed ? 'Installed' : s.installing ? 'Downloading…' : 'Get'}</button>
        </li>
      })}
    </ul>
  )
}
