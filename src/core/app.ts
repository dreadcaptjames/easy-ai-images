import { copyFile, mkdir, open, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type {
  AppEvents, AppState, DownloadItem, EngineState, GalleryItem, GenRequest, Hardware, Inspection, Job, LibraryModel, ModelDetails, RemoteFile, SearchHit,
  SearchPage, SearchQuery, Tool, Settings, SettingsView, SiteId, StarterPick
} from '../shared/types'
import { Downloads } from './downloads'
import { Engine, GenerationError, runWorkflow, type OutputFile, type RunEvents } from './engine'
import { faceRegion, mergeFaces, detectionTiles, type Box } from './faces'
import { FAMILIES, HELPERS, helperIds, unsupportedReason } from './families'
import { detectHardware } from './hardware'
import { identify } from './identify'
import { enginePaths, installEngine, isInstalled } from './installer'
import { helperInfo, isInside, Library } from './library'
import { readRemoteHeader } from './safetensors'
import { civitaiDetails, searchCivitai } from './sources/civitai'
import { helperFile, hfFileUrl, huggingFaceDetails, searchHuggingFace } from './sources/huggingface'
import { STARTERS } from './starters'
import { errorText, newId, readJson, shortHash, writeJson, type Fetch } from './util'
import { buildFaceFix, buildFaceSearch, buildUpscale, buildWorkflow, type Resolved } from './workflows'

export interface Platform {
  version: string
  configDir: string
  defaultDataDir: string
  uv: string
  fetch: Fetch
  /** Keeps site keys unreadable to other programs where the system supports it. */
  secrets: { available: boolean; lock(text: string): string; unlock(text: string): string }
  emit<K extends keyof AppEvents>(event: K, value: AppEvents[K]): void
  torchArgs?: string[]
}

interface SavedSettings extends Settings { tokens: Partial<Record<SiteId, string>> }

const SITES: SiteId[] = ['huggingface', 'civitai']

export class App {
  settings!: SavedSettings
  library!: Library
  downloads!: Downloads
  hardware!: Hardware
  engineState: EngineState = { phase: 'not-installed' }
  private engine?: Engine
  private engineWork: Promise<void> = Promise.resolve()
  private install?: AbortController
  private installLog: string[] = []
  private jobs: Job[] = []
  private jobAborts = new Map<string, AbortController>()
  private working = false
  private restartDue = false
  private items: GalleryItem[] = []

  constructor(private platform: Platform) {}

  async start(): Promise<void> {
    const defaults: SavedSettings = { dataDir: this.platform.defaultDataDir, extraModelDirs: [], gpu: 'auto', showMature: false, embedSettings: true, engineOptions: '', checkForUpdates: true, tokens: {} }
    this.settings = { ...defaults, ...(await readJson<Partial<SavedSettings>>(this.settingsPath, {})) }
    this.hardware = await detectHardware()
    await this.openDataDir()
    if (await isInstalled(this.dirs.engine)) void this.startEngine()
  }

  /** Whether closing the app now would throw away a picture or video in the making. */
  get busy() { return this.jobs.some((j) => j.status === 'waiting' || j.status === 'running') }

  async stop(): Promise<void> {
    this.install?.abort()
    for (const abort of this.jobAborts.values()) abort.abort()
    await Promise.all([this.downloads?.shutdown(), this.engine?.stop()])
  }

  // ---- folders and settings

  get dirs() {
    const root = this.settings.dataDir
    return { root, engine: join(root, 'engine'), models: join(root, 'models'), output: join(root, 'pictures'), input: join(root, 'engine-data', 'input'), base: join(root, 'engine-data'), state: join(root, 'state'), downloads: join(root, 'downloads'), previews: join(root, 'state', 'previews') }
  }
  private get settingsPath() { return join(this.platform.configDir, 'settings.json') }

  private async openDataDir(): Promise<void> {
    for (const dir of Object.values(this.dirs)) await mkdir(dir, { recursive: true })
    this.library = new Library(this.dirs.models, this.dirs.state, () => this.settings.extraModelDirs)
    await this.library.load()
    this.downloads = new Downloads(this.dirs.downloads, {
      fetch: this.platform.fetch,
      token: (site) => this.token(site),
      changed: (items) => this.platform.emit('downloads', items),
      finished: (item, path) => this.adopt(item, path)
    })
    await this.downloads.load()
    this.items = await this.readGallery()
    this.engineState = { phase: (await isInstalled(this.dirs.engine)) ? 'stopped' : 'not-installed' }
  }

  settingsView(): SettingsView {
    const { tokens, ...settings } = this.settings
    return { ...settings, hasCivitaiToken: Boolean(tokens.civitai), hasHuggingfaceToken: Boolean(tokens.huggingface), encryptedTokens: this.platform.secrets.available }
  }

  state(): Omit<AppState, 'update'> {
    return { platform: process.platform, version: this.platform.version, settings: this.settingsView(), hardware: this.hardware, engine: this.engineState, downloads: this.downloads.list(), jobs: this.jobs }
  }

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    const before = { ...this.settings }
    const allowed: (keyof Settings)[] = ['dataDir', 'extraModelDirs', 'gpu', 'showMature', 'embedSettings', 'engineOptions', 'checkForUpdates']
    for (const key of allowed) if (patch[key] !== undefined) Object.assign(this.settings, { [key]: patch[key] })
    const moved = before.dataDir !== this.settings.dataDir
    if (moved && this.engineState.phase === 'installing') {
      this.settings.dataDir = before.dataDir
      throw new Error('Wait for setup to finish before changing the folder.')
    }
    await this.saveSettings()
    if (moved) {
      await this.engine?.stop()
      this.engine = undefined
      await this.downloads.shutdown()
      if (before.dataDir === this.platform.defaultDataDir) await removeEmpty(before.dataDir)
      await this.openDataDir()
      this.platform.emit('engine', this.engineState)
      this.platform.emit('downloads', this.downloads.list())
      this.platform.emit('gallery', null)
      if (this.engineState.phase === 'stopped') void this.startEngine()
    } else if (patch.extraModelDirs || patch.embedSettings !== undefined || patch.engineOptions !== undefined) {
      await this.library.scan()
      if (this.engine) this.restartWhenIdle()
    }
    this.platform.emit('models', null)
  }

  async setToken(site: SiteId, token: string): Promise<void> {
    if (!SITES.includes(site)) return
    const clean = token.trim()
    if (clean) this.settings.tokens[site] = this.platform.secrets.lock(clean)
    else delete this.settings.tokens[site]
    await this.saveSettings()
    if (clean) for (const item of this.downloads.list()) if (item.needsToken === site) this.downloads.resume(item.id)
  }

  private token(site: SiteId): string {
    const locked = this.settings.tokens[site]
    try {
      return locked ? this.platform.secrets.unlock(locked) : ''
    } catch {
      return ''
    }
  }

  private async saveSettings(): Promise<void> {
    await writeJson(this.settingsPath, this.settings, 0o600)
    this.platform.emit('settings', this.settingsView())
  }

  // ---- engine

  private setEngine(state: EngineState): void {
    this.engineState = state
    this.platform.emit('engine', state)
  }

  private get vendor() { return this.settings.gpu === 'auto' ? this.hardware.vendor : this.settings.gpu }

  async installEngine(): Promise<void> {
    if (this.engineState.phase === 'installing') return
    const abort = (this.install = new AbortController())
    this.installLog = []
    this.setEngine({ phase: 'installing', progress: { step: 1, steps: 5, label: 'Getting started', detail: '' } })
    let last = 0
    try {
      await this.engine?.stop()
      this.engine = undefined
      await installEngine(this.dirs.engine, {
        uv: this.platform.uv, fetch: this.platform.fetch, vendor: this.vendor, signal: abort.signal, torchArgs: this.platform.torchArgs,
        log: (line) => { this.installLog.push(line); if (this.installLog.length > 2000) this.installLog.shift() },
        progress: (progress) => {
          if (progress.detail && Date.now() - last < 150) return
          last = Date.now()
          this.setEngine({ phase: 'installing', progress })
        }
      })
    } catch (error) {
      this.installLog.push(errorText(error))
      this.setEngine(abort.signal.aborted ? { phase: 'not-installed' } : { phase: 'install-failed', error: errorText(error) })
      return
    }
    await this.startEngine()
  }

  cancelInstall = () => this.install?.abort()

  /** Starts, or restarts, one at a time no matter how often it is asked. */
  startEngine(): Promise<void> {
    return (this.engineWork = this.engineWork.then(async () => {
      this.setEngine({ phase: 'starting' })
      await this.engine?.stop()
      const engine = (this.engine = new Engine({
        paths: enginePaths(this.dirs.engine), folders: { base: this.dirs.base, models: this.dirs.models, output: this.dirs.output, input: this.dirs.input },
        extraModelDirs: this.settings.extraModelDirs, cpu: this.vendor === 'cpu', embedSettings: this.settings.embedSettings, extraArgs: this.settings.engineOptions.split(/\s+/).filter(Boolean),
        onExit: (error) => {
          if (this.engine !== engine) return
          this.setEngine({ phase: 'crashed', error })
          // Each crash uses up the job that caused it, so this can't go round forever.
          if (this.jobs.some((j) => j.status === 'waiting')) void this.startEngine()
        }
      }))
      try {
        await engine.start()
        this.setEngine({ phase: 'ready', url: engine.url, device: engine.device })
        void this.work()
      } catch (error) {
        if (this.engine !== engine) return
        this.setEngine({ phase: 'crashed', error: errorText(error) })
        for (const job of this.jobs) if (job.status === 'waiting') Object.assign(job, { status: 'error', error: `The image engine could not start. ${errorText(error).split('\n')[0]}`, errorDetail: this.engineLog().slice(-4000) })
        this.platform.emit('jobs', this.jobs)
      }
    }))
  }

  /** Changing a setting must not throw away a video that has been cooking for ten minutes. */
  private restartWhenIdle(): void {
    if (this.working) this.restartDue = true
    else void this.startEngine()
  }

  engineLog = () => [...this.installLog, this.engine?.logText() ?? ''].join('\n')

  // ---- finding and getting models

  search(query: SearchQuery): Promise<SearchPage> {
    return reach(query.site, query.site === 'civitai'
      ? searchCivitai(this.platform.fetch, query, this.token('civitai'), this.settings.showMature, AbortSignal.timeout(30_000))
      : searchHuggingFace(this.platform.fetch, query, this.token('huggingface'), AbortSignal.timeout(30_000)).then((page) => ({ ...page, hits: page.hits.filter((hit) => this.settings.showMature || !hit.mature) })))
  }

  details(hit: SearchHit): Promise<ModelDetails> {
    return reach(hit.site, hit.site === 'civitai'
      ? civitaiDetails(this.platform.fetch, hit, this.token('civitai'), this.settings.showMature, AbortSignal.timeout(30_000))
      : huggingFaceDetails(this.platform.fetch, hit, this.token('huggingface'), AbortSignal.timeout(30_000)))
  }

  /** Peeks inside a file before it is downloaded, to say whether it will work and what else it needs. */
  async inspect(file: RemoteFile): Promise<Inspection> {
    checkRemote(file)
    if (file.unsafeFormat) return { supported: true, helpers: [], familyLabel: file.family && FAMILIES[file.family].label }
    const token = this.token(file.site)
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    const info = identify(await readRemoteHeader(this.platform.fetch, file.url, headers, AbortSignal.timeout(30_000)), file.filename)
    const familyLabel = info.family && FAMILIES[info.family].label
    if (info.kind !== 'checkpoint' && info.kind !== 'diffusion_model') return { info, familyLabel, supported: info.kind !== 'unknown', helpers: [] }
    const problem = unsupportedReason(info)
    return { info, familyLabel, supported: !problem, problem, helpers: problem ? [] : this.missing(helperIds(info)).map(helperInfo) }
  }

  private missing = (ids: string[]) => ids.filter((id) => !this.library.findHelper(id))

  download(file: RemoteFile): void {
    checkRemote(file)
    this.downloads.add(file)
  }

  private addHelpers(ids: string[], forTitle: string): void {
    for (const id of this.missing(ids)) this.downloads.add(helperFile(HELPERS[id]), forTitle)
  }

  private async adopt(item: DownloadItem, tempPath: string): Promise<void> {
    const preview = item.helperFor ? undefined : await this.savePreview(item.file.previewUrl).catch(() => undefined)
    const { path, info } = await this.library.adopt(item, tempPath, preview)
    this.platform.emit('models', null)
    const model = this.library.list().find((m) => m.path === path)
    if (model && !unsupportedReason(info)) this.addHelpers(model.missingHelpers.map((h) => h.id), item.file.title)
  }

  /** Keeps a copy of the sample picture, so the library looks right offline. */
  private async savePreview(url?: string): Promise<string | undefined> {
    if (!url || !/^https:\/\//.test(url)) return undefined
    const response = await this.platform.fetch(url, { signal: AbortSignal.timeout(20_000) })
    const type = /^image\/(jpeg|png|webp|gif)/.exec(response.headers.get('content-type') ?? '')?.[1]
    if (!response.ok || !type || Number(response.headers.get('content-length') ?? 0) > 15e6) return undefined
    const name = `${shortHash(url)}.${type}`
    await writeFile(join(this.dirs.previews, name), Buffer.from(await response.arrayBuffer()))
    return name
  }

  starters(): StarterPick[] {
    const vram = this.vendor === 'cpu' ? 0 : this.hardware.vramGb ?? 8
    const models = this.library.list()
    const queue = this.downloads.list()
    const fits = STARTERS.filter((s) => s.minVramGb <= vram)
    const best = (fits.find((s) => s.media === 'image') ?? STARTERS.find((s) => s.minVramGb === 0))?.id
    return STARTERS.map((s) => {
      const filename = basename(s.file)
      return {
        id: s.id, title: s.title, blurb: s.blurb, media: s.media, minVramGb: s.minVramGb, recommended: s.id === best,
        totalSize: s.size + s.helpers.filter((id) => !this.library.findHelper(id)).reduce((sum, id) => sum + HELPERS[id].size, 0),
        installed: models.some((m) => m.filename === filename),
        installing: queue.some((d) => d.file.key === `${s.repo}/${s.file}` && d.status !== 'done')
      }
    })
  }

  installStarter(id: string): void {
    const starter = STARTERS.find((s) => s.id === id)
    if (!starter) return
    const pageUrl = `https://huggingface.co/${starter.repo}`
    this.downloads.add({
      site: 'huggingface', key: `${starter.repo}/${starter.file}`, url: hfFileUrl(starter.repo, starter.file), filename: basename(starter.file), label: starter.title,
      size: starter.size, unsafeFormat: false, declaredKind: 'diffusion_model', triggerWords: [], title: starter.title, pageUrl
    })
    this.addHelpers(starter.helpers, starter.title)
  }

  installHelpers(modelId: string): void {
    const model = this.library.get(modelId)
    if (model) this.addHelpers(model.missingHelpers.map((h) => h.id), model.title)
  }

  async models(): Promise<LibraryModel[]> { return this.library.scan() }

  // ---- making pictures

  generate(request: GenRequest): void {
    const model = this.library.get(request.modelId)
    if (!model?.usable) throw new Error(model?.problem ?? 'That model is not ready yet.')
    const job: Job = { id: newId(), request: sanitize(request, model), modelTitle: model.title, media: model.media!, status: 'waiting', progress: 0, stage: 'Waiting', results: [] }
    this.enqueue(job)
  }

  /** Makes a finished picture bigger, or fixes the faces in it. The original is kept. */
  improve(galleryId: string, tool: Tool): void {
    const item = this.galleryItem(galleryId)
    if (!item || item.media !== 'image') throw new Error('That picture is gone.')
    if (tool.kind === 'faces') this.faceModel(item)
    const clean: Tool = tool.kind === 'upscale' ? { kind: 'upscale', scale: tool.scale === 4 ? 4 : 2 } : { kind: 'faces', strength: Math.min(0.8, Math.max(0.1, Number(tool.strength) || 0.4)) }
    this.enqueue({ id: newId(), request: item.request, tool: clean, source: { id: item.id, url: item.url }, modelTitle: item.modelTitle, media: 'image', status: 'waiting', progress: 0, stage: 'Waiting', results: [] })
  }

  /** Faces are redrawn by the model that made the picture, or failing that by any other picture model. */
  private faceModel(item: GalleryItem): LibraryModel {
    const models = this.library.list().filter((m) => m.usable && m.media === 'image')
    const model = models.find((m) => m.id === item.request.modelId) ?? models[0]
    if (!model) throw new Error('Fixing faces needs a picture model. Get one under Find models first.')
    return model
  }

  private enqueue(job: Job): void {
    const open = (j: Job) => j.status === 'waiting' || j.status === 'running'
    this.jobs = [...this.jobs.filter(open), job, ...this.jobs.filter((j) => !open(j)).slice(0, 20)]
    this.jobAborts.set(job.id, new AbortController())
    this.platform.emit('jobs', this.jobs)
    if (this.engineState.phase === 'crashed') void this.startEngine()
    else void this.work()
  }

  cancelJob(id: string): void {
    const job = this.jobs.find((j) => j.id === id)
    if (job?.status === 'waiting') job.status = 'cancelled'
    this.jobAborts.get(id)?.abort()
    this.platform.emit('jobs', this.jobs)
  }

  private async work(): Promise<void> {
    if (this.working) return
    this.working = true
    try {
      for (;;) {
        const job = this.jobs.find((j) => j.status === 'waiting')
        if (!job || this.engineState.phase !== 'ready') return
        await this.runJob(job, this.engineState.url)
        if (this.restartDue) {
          this.restartDue = false
          void this.startEngine() // which carries on with the queue once it is up
          return
        }
      }
    } finally {
      this.working = false
    }
  }

  private async runJob(job: Job, url: string): Promise<void> {
    const abort = this.jobAborts.get(job.id)!
    let last = 0
    const update = (patch: Partial<Job>, force = false) => {
      Object.assign(job, patch)
      if (!force && Date.now() - last < 80) return
      last = Date.now()
      this.platform.emit('jobs', this.jobs)
    }
    update({ status: 'running', stage: 'Getting ready' }, true)
    try {
      const events: RunEvents = {
        progress: (fraction, stage) => update(fraction >= 0 ? { progress: fraction, stage } : { stage }),
        preview: (preview) => update({ preview })
      }
      const prefix = `${new Date().toLocaleDateString('sv')}/${job.id}`
      let files: OutputFile[]
      const source = job.source && this.galleryItem(job.source.id)
      if (job.tool) {
        if (!source) throw new Error('That picture is gone.')
        files = await this.runTool(job.tool, source, url, prefix, events, abort.signal)
      } else {
        const model = this.library.get(job.request.modelId)
        if (!model?.usable) throw new Error('That model is no longer here.')
        files = (await runWorkflow(url, buildWorkflow(job.request, this.resolve(model, job.request, prefix)), events, abort.signal)).files
      }
      const results: GalleryItem[] = []
      for (const [index, file] of files.entries()) {
        const id = `${job.id}-${index}`
        const path = join(this.dirs.output, file.subfolder, file.filename)
        const item: GalleryItem = { id, path, url: `easyai://picture/${id}${extname(path)}`, media: job.media, createdAt: Date.now(), modelTitle: job.modelTitle, request: job.request }
        if (job.tool) Object.assign(item, await pngSize(path), { tools: [...(source?.tools ?? []), job.tool] })
        await writeJson(join(this.recordsDir, `${id}.json`), { ...item, path: join(file.subfolder, file.filename) })
        results.push(item)
      }
      if (!results.length) throw new Error('The image engine finished without making a picture.')
      this.items = [...results, ...this.items]
      update({ status: 'done', progress: 1, preview: undefined, results }, true)
      this.platform.emit('gallery', null)
    } catch (error) {
      // If the whole engine went down, it knows better than the broken connection what happened.
      const crash = error instanceof GenerationError || abort.signal.aborted ? undefined : await this.crashReason(url)
      if (abort.signal.aborted) update({ status: 'cancelled', preview: undefined }, true)
      else if (crash) update({ status: 'error', preview: undefined, error: crash, errorDetail: this.engineLog().slice(-4000) }, true)
      else update({ status: 'error', preview: undefined, error: errorText(error), errorDetail: error instanceof GenerationError ? error.detail : undefined }, true)
    } finally {
      this.jobAborts.delete(job.id)
    }
  }

  /** Finds the files a request needs, under the names the engine knows them by. */
  private resolve(model: LibraryModel, request: GenRequest, outputPrefix: string): Resolved {
    return {
      info: model, model: model.loaderName, partner: this.library.partnerOf(model)?.loaderName,
      helpers: Object.fromEntries(helperIds(model).map((id) => [id, this.library.findHelper(id)!.loaderName])),
      loras: request.loras.map(({ id, strength }) => {
        const lora = this.library.get(id)
        if (!lora) throw new Error('One of the add-ons is no longer here.')
        return { name: lora.loaderName, strength }
      }),
      startImage: request.startImage, outputPrefix
    }
  }

  private async runTool(tool: Tool, item: GalleryItem, url: string, prefix: string, events: RunEvents, signal: AbortSignal): Promise<OutputFile[]> {
    const { width, height } = await pngSize(item.path)
    if (tool.kind === 'upscale' && width * height * tool.scale ** 2 > MAX_UPSCALED) throw new GenerationError(`This picture is already ${width} × ${height}. Making it ${tool.scale}× bigger would be too much for most computers.`, '')
    const helper = await this.fetchHelper(tool.kind === 'upscale' ? 'upscaler' : 'face-finder', events, signal)
    const { name: image } = await this.useAsStartImage(item.id)
    try {
      if (tool.kind === 'upscale') return (await runWorkflow(url, buildUpscale(image, helper, tool.scale, prefix), events, signal)).files

      const model = this.faceModel(item)
      const search = buildFaceSearch(image, helper, width, height)
      const { texts } = await runWorkflow(url, search.graph, events, signal)
      const faces = mergeFaces(detectionTiles(width, height), search.nodes.map((node) => parseBoxes(texts[node])), width, height)
      if (!faces.length) throw new GenerationError('No faces were found in this picture.', '')
      const { area, multiple } = model.defaults!
      const closeUp = Math.floor(Math.min(1024, Math.sqrt(area)) / multiple) * multiple
      // Redrawing a face that is already bigger than the model can paint would only make it blurrier.
      const regions = faces.map((face) => faceRegion(face, width, height)).filter((region) => region.size <= closeUp * 1.25)
      if (!regions.length) throw new GenerationError('The faces here are already large, so redrawing them would only lose detail. Try this on a smaller version of the picture.', '')
      const request: GenRequest = model.id === item.request.modelId
        ? { ...item.request, startImage: undefined }
        : { ...item.request, ...model.defaults!, startImage: undefined, loras: [] }
      return (await runWorkflow(url, buildFaceFix(request, this.resolve(model, request, prefix), image, regions, closeUp, tool.strength), events, signal)).files
    } finally {
      await rm(join(this.dirs.input, image), { force: true })
    }
  }

  /** Gets a small helper file the first time a tool needs it, and says so while it does. */
  private async fetchHelper(id: string, events: RunEvents, signal: AbortSignal): Promise<string> {
    const wanted = HELPERS[id]
    for (let asked = false; ; asked = true) {
      const have = this.library.findHelper(id)
      if (have) return have.loaderName
      const item = asked ? this.downloads.list().find((d) => d.file.key === `${wanted.repo}/${wanted.file}`) : this.downloads.add(helperFile(wanted), 'picture tools', true)
      if (!item || item.status === 'paused') throw new GenerationError(`This needs the ${wanted.label}, and its download was stopped.`, '')
      if (item.status === 'error') throw new GenerationError(`Could not get the ${wanted.label}. ${item.error}`, '')
      events.progress(item.total ? item.received / item.total : 0, `Getting the ${wanted.label}, first time only`)
      await new Promise((resolve) => setTimeout(resolve, 250))
      signal.throwIfAborted()
    }
  }

  private async crashReason(url: string): Promise<string | undefined> {
    const engine = this.engine
    for (let i = 0; i < 20 && engine?.url === url; i++) {
      if (engine.failure) return engine.failure
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return engine?.failure
  }

  // ---- gallery and start pictures

  private get recordsDir() { return join(this.dirs.state, 'gallery') }

  private async readGallery(): Promise<GalleryItem[]> {
    const names = (await readdir(this.recordsDir).catch(() => [])).filter((name) => name.endsWith('.json'))
    const items: GalleryItem[] = []
    for (const name of names) {
      const item = await readJson<GalleryItem | null>(join(this.recordsDir, name), null)
      if (item) items.push({ ...item, path: join(this.dirs.output, item.path) })
    }
    return items.sort((a, b) => b.createdAt - a.createdAt)
  }

  gallery = () => this.items
  galleryItem = (id: string) => this.items.find((item) => item.id === id)

  async deleteGalleryItem(id: string): Promise<void> {
    const item = this.galleryItem(id)
    if (!item) return
    if (isInside(this.dirs.output, item.path)) await rm(item.path, { force: true })
    await rm(join(this.recordsDir, `${id}.json`), { force: true })
    this.items = this.items.filter((other) => other !== item)
    this.platform.emit('gallery', null)
  }

  async importImage(name: string, data: Uint8Array): Promise<{ name: string; url: string }> {
    const extension = /\.(png|jpe?g|webp|bmp)$/i.exec(name)?.[0].toLowerCase()
    if (!extension) throw new Error('Please choose a PNG, JPG or WebP picture.')
    const saved = `${newId()}${extension}`
    await writeFile(join(this.dirs.input, saved), data)
    return { name: saved, url: `easyai://input/${saved}` }
  }

  async useAsStartImage(galleryId: string): Promise<{ name: string; url: string }> {
    const item = this.galleryItem(galleryId)
    if (!item || item.media !== 'image') throw new Error('That picture is gone.')
    const saved = `${newId()}${extname(item.path)}`
    await copyFile(item.path, join(this.dirs.input, saved))
    return { name: saved, url: `easyai://input/${saved}` }
  }

  /** Turns an easyai:// address into a file, for the three kinds of picture the window may show. */
  resolveUrl(address: string): string | undefined {
    const { host, pathname } = new URL(address)
    const name = decodeURIComponent(pathname.slice(1))
    if (host === 'picture') return this.galleryItem(name.replace(/\.[^.]+$/, ''))?.path
    if (!/^[a-f0-9]+\.[a-z]+$/.test(name)) return undefined
    if (host === 'preview') return join(this.dirs.previews, name)
    if (host === 'input') return join(this.dirs.input, name)
    return undefined
  }
}

/** 100 megapixels: a 2560 × 2560 picture made 4 times bigger. */
const MAX_UPSCALED = 105e6

/** Width and height from the first bytes of a PNG, which is what the engine always saves. */
async function pngSize(path: string): Promise<{ width: number; height: number }> {
  const file = await open(path)
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(24), 0, 24, 0)
    if (bytesRead < 24 || buffer.toString('latin1', 1, 4) !== 'PNG') throw new Error('This picture can\'t be read.')
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  } finally {
    await file.close()
  }
}

/** The detector answers with one list of faces per picture. */
export function parseBoxes(text = '[]'): Box[] {
  const frames = JSON.parse(text) as Box[] | Box[][]
  return frames.flat().filter((box) => box.width > 0 && box.height > 0)
}

/** Network failures come with cryptic codes; say what they mean. */
async function reach<T>(site: SiteId, work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    const text = errorText(error)
    if (!/net::|fetch failed|timeout|aborted/i.test(text)) throw error
    throw new Error(`Couldn't reach ${site === 'civitai' ? 'Civitai' : 'Hugging Face'}. Check your internet connection. The site may also be down, or blocked where you are.`)
  }
}

/** Clears away folders with nothing in them, and leaves everything else. */
async function removeEmpty(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await removeEmpty(join(dir, entry.name))
  await rmdir(dir).catch(() => {})
}

/** Files are only ever fetched from the two sites the app knows. */
export function checkRemote(file: RemoteFile): void {
  const host = { huggingface: 'huggingface.co', civitai: 'civitai.com' }[file.site]
  const url = new URL(file.url)
  if (url.protocol !== 'https:' || url.host !== host) throw new Error('That download address is not allowed.')
}

function sanitize(request: GenRequest, model: LibraryModel): GenRequest {
  const number = (value: unknown, low: number, high: number, fallback: number) => (Number.isFinite(value) ? Math.min(high, Math.max(low, value as number)) : fallback)
  const { multiple, maxSeconds } = model.defaults!
  const side = (value: number) => Math.round(number(value, 128, 4096, 512) / multiple) * multiple
  if (model.needsStartImage && !request.startImage) throw new Error('This model turns a picture into a video. Add a start picture first.')
  if (request.startImage && !/^[a-f0-9]+\.[a-z]+$/.test(request.startImage)) throw new Error('Bad start picture.')
  return {
    ...request, width: side(request.width), height: side(request.height), count: model.media === 'video' ? 1 : Math.round(number(request.count, 1, 16, 1)),
    steps: Math.round(number(request.steps, 1, 150, model.defaults!.steps)), cfg: number(request.cfg, 0, 30, model.defaults!.cfg),
    seed: Math.floor(number(request.seed, 0, Number.MAX_SAFE_INTEGER, 0)), seconds: number(request.seconds, 0.2, (maxSeconds ?? 5) * 2, 2),
    startImage: model.canStartFromImage ? request.startImage : undefined
  }
}
