import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { DownloadItem, RemoteFile, SiteId } from '../shared/types'
import { errorText, newId, readJson, writeJson, type Fetch } from './util'

const MAX_ACTIVE = 2
const MAX_RETRIES = 12
const SPARE_BYTES = 1024 ** 3

export interface DownloadHooks {
  fetch: Fetch
  token(site: SiteId): string
  changed(items: DownloadItem[]): void
  /** Takes the finished, verified file and puts it where it belongs. */
  finished(item: DownloadItem, tempPath: string): Promise<void>
}

class Fatal extends Error {
  constructor(message: string, readonly needsToken?: SiteId) { super(message) }
}

/** A download queue that survives dropped connections and restarts, and checks what it got. */
export class Downloads {
  private items: DownloadItem[] = []
  private active = new Map<string, AbortController>()
  private runs = new Set<Promise<void>>()
  private lastEmit = 0
  private closing = false
  private saving: Promise<unknown> = Promise.resolve()
  private retryDelay: (attempt: number) => number

  constructor(private dir: string, private hooks: DownloadHooks, retryDelay?: (attempt: number) => number) {
    this.retryDelay = retryDelay ?? ((attempt) => Math.min(30_000, 1000 * 2 ** attempt))
  }

  async load(): Promise<void> {
    const saved = await readJson<DownloadItem[]>(this.indexPath, [])
    this.items = saved.filter((item) => item.status !== 'done').map((item) => ({ ...item, speed: 0, status: item.status === 'downloading' || item.status === 'checking' ? 'queued' : item.status }))
    this.pump()
  }

  list = () => this.items

  add(file: RemoteFile, helperFor?: string, urgent?: boolean): DownloadItem {
    const existing = this.items.find((item) => item.file.key === file.key && item.file.site === file.site && item.status !== 'done')
    if (existing) {
      existing.urgent ||= urgent
      if (existing.status === 'error' || existing.status === 'paused') this.resume(existing.id)
      else this.pump()
      return existing
    }
    this.items = this.items.filter((item) => item.file.key !== file.key)
    const item: DownloadItem = { id: newId(), file, status: 'queued', received: 0, total: file.size, speed: 0, helperFor, urgent }
    this.items.push(item)
    this.emit(true)
    this.pump()
    return item
  }

  pause(id: string): void {
    const item = this.find(id)
    if (!item || item.status === 'done' || item.status === 'checking') return
    item.status = 'paused'
    this.active.get(id)?.abort()
    this.emit(true)
  }

  resume(id: string): void {
    const item = this.find(id)
    if (!item || (item.status !== 'paused' && item.status !== 'error')) return
    Object.assign(item, { status: 'queued', error: undefined, needsToken: undefined })
    this.emit(true)
    this.pump()
  }

  async remove(id: string): Promise<void> {
    const item = this.find(id)
    if (!item) return
    this.items = this.items.filter((other) => other !== item)
    this.active.get(id)?.abort()
    this.emit(true)
    await rm(this.partPath(id), { force: true }).catch(() => {})
  }

  /** Stops everything without losing progress, for when the app closes. */
  async shutdown(): Promise<void> {
    this.closing = true
    for (const controller of this.active.values()) controller.abort()
    await Promise.all(this.runs)
    if (this.items.length) await this.save()
  }

  private get indexPath() { return join(this.dir, 'queue.json') }
  private partPath = (id: string) => join(this.dir, `${id}.part`)
  private find = (id: string) => this.items.find((item) => item.id === id)

  private pump(): void {
    for (const item of this.items) {
      if (!item.urgent && this.active.size >= MAX_ACTIVE) continue
      if (item.status !== 'queued' || this.active.has(item.id)) continue
      const controller = new AbortController()
      this.active.set(item.id, controller)
      item.status = 'downloading'
      const run = this.run(item, controller.signal).finally(() => {
        this.runs.delete(run)
        this.active.delete(item.id)
        if (!this.find(item.id)) void rm(this.partPath(item.id), { force: true }).catch(() => {})
        this.emit(true)
        if (!this.closing) this.pump()
      })
      this.runs.add(run)
    }
  }

  private async run(item: DownloadItem, signal: AbortSignal): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true })
      for (let attempt = 0; ; attempt++) {
        const before = item.received
        try {
          await this.transfer(item, signal)
          break
        } catch (error) {
          if (signal.aborted || error instanceof Fatal) throw error
          if (item.received > before) attempt = 0
          if (attempt >= MAX_RETRIES) throw new Error(`The connection keeps dropping (${errorText(error)}). Your progress is saved.`)
          item.speed = 0
          await sleep(this.retryDelay(attempt), signal)
        }
      }
      Object.assign(item, { status: 'checking', speed: 0 })
      this.emit(true)
      if (item.file.sha256 && (await sha256(this.partPath(item.id), signal)) !== item.file.sha256.toLowerCase()) {
        await rm(this.partPath(item.id), { force: true })
        item.received = 0
        throw new Fatal('The file arrived damaged. Try the download again.')
      }
      signal.throwIfAborted()
      await this.hooks.finished(item, this.partPath(item.id))
      item.status = 'done'
    } catch (error) {
      item.speed = 0
      if (signal.aborted) {
        if (item.status === 'checking' || item.status === 'downloading') item.status = 'queued'
        return
      }
      Object.assign(item, { status: 'error', error: diskFull(error) ? 'Your disk is full.' : errorText(error), needsToken: error instanceof Fatal ? error.needsToken : undefined })
    }
  }

  private async transfer(item: DownloadItem, signal: AbortSignal): Promise<void> {
    const path = this.partPath(item.id)
    let have = await stat(path).then((s) => s.size, () => 0)
    if (item.file.size && have > item.file.size && !item.file.sha256) have = 0
    item.received = have
    const token = this.hooks.token(item.file.site)
    // Sign in only on the site itself; the storage servers it forwards to must not see the key.
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    if (have) headers.Range = `bytes=${have}-`
    const response = await this.hooks.fetch(item.file.url, { headers, signal })

    if (response.status === 416 && have) return
    if (response.status === 401 || response.status === 403 || /text\/html/.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      throw new Fatal(signInMessage(item.file.site, Boolean(token)), item.file.site)
    }
    if (response.status === 404 || response.status === 410) throw new Fatal('This file is no longer on the site.')
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)

    const resumed = response.status === 206
    if (!resumed) have = 0
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length) item.total = have + length
    item.received = have

    const disk = await statfs(this.dir)
    if (length && disk.bavail * disk.bsize < length + SPARE_BYTES) {
      await response.body.cancel()
      throw new Fatal(`Not enough disk space. This needs ${(length / 1e9).toFixed(1)} GB more.`)
    }

    const file = await open(path, resumed ? 'a' : 'w')
    const samples: [time: number, bytes: number][] = [[Date.now(), have]]
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        await file.write(chunk)
        item.received += chunk.length
        const now = Date.now()
        if (now - samples.at(-1)![0] > 500) {
          samples.push([now, item.received])
          if (samples.length > 10) samples.shift()
          item.speed = ((item.received - samples[0][1]) / (now - samples[0][0])) * 1000
          this.emit()
        }
      }
    } finally {
      await file.close()
    }
    if (length && item.received < item.total) throw new Error('connection closed early')
  }

  private emit(force = false): void {
    const now = Date.now()
    if (!force && now - this.lastEmit < 300) return
    this.lastEmit = now
    this.hooks.changed(this.items)
    if (force) void this.save()
  }

  /** One write at a time, so an older list can never land on top of a newer one. */
  private save(): Promise<unknown> {
    return (this.saving = this.saving.then(() => writeJson(this.indexPath, this.items)).catch(() => {}))
  }
}

function signInMessage(site: SiteId, hadToken: boolean): string {
  const name = site === 'civitai' ? 'Civitai' : 'Hugging Face'
  if (site === 'huggingface' && hadToken) return "Hugging Face wants you to accept this model's terms first. Open its page, accept, then try again."
  return hadToken ? `${name} did not accept your key for this file. Some files are only for paying members.` : `${name} only gives this file to signed-in people. Add your free ${name} key, then try again.`
}

const diskFull = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOSPC'

async function sha256(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 4 * 1024 * 1024, signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
}
