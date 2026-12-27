export type FamilyId =
  | 'sd15' | 'sd2' | 'sdxl' | 'sd3' | 'flux1' | 'flux2' | 'chroma' | 'zimage' | 'krea2' | 'qwen'
  | 'wan21' | 'wan22-5b' | 'wan22-14b'

export type ModelKind =
  | 'checkpoint' | 'diffusion_model' | 'lora' | 'vae' | 'text_encoder' | 'clip_vision'
  | 'embedding' | 'controlnet' | 'upscaler' | 'detector' | 'unknown'

export type Media = 'image' | 'video'

/** What we can tell about a model file by looking inside it. */
export interface ModelInfo {
  kind: ModelKind
  family?: FamilyId
  /** Family-specific flavour, e.g. "schnell", "4b", "i2v-14b". */
  variant?: string
  /** Few-step ("turbo", "lightning"...) model. */
  distilled?: boolean
  hasTextEncoder?: boolean
  hasVae?: boolean
}

export interface GenDefaults {
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  /** Pixel area the model was trained for. */
  area: number
  /** Width and height must be multiples of this. */
  multiple: number
  fps?: number
  maxSeconds?: number
}

export interface LibraryModel extends ModelInfo {
  id: string
  /** Name ComfyUI knows the file by: its path relative to the search folder. */
  loaderName: string
  path: string
  filename: string
  title: string
  size: number
  addedAt: number
  external: boolean
  baseModel?: string
  triggerWords: string[]
  previewUrl?: string
  pageUrl?: string
  media?: Media
  familyLabel?: string
  /** Set for models that can be picked on the Create screen. */
  usable: boolean
  /** Why not, in plain words, when `usable` is false. */
  problem?: string
  missingHelpers: HelperInfo[]
  defaults?: GenDefaults
  usesNegative?: boolean
  needsStartImage?: boolean
  canStartFromImage?: boolean
  canEdit?: boolean
}

export interface HelperInfo { id: string; label: string; size: number }

export type SiteId = 'huggingface' | 'civitai'

export interface SearchQuery {
  site: SiteId
  text: string
  type: 'model' | 'lora'
  family?: FamilyId
  sort: 'popular' | 'newest'
  cursor?: string
}

export interface SearchHit {
  site: SiteId
  id: string
  title: string
  author?: string
  downloads?: number
  likes?: number
  baseModel?: string
  previewUrl?: string
  previewIsVideo?: boolean
  pageUrl: string
  mature?: boolean
  gated?: boolean
}

export interface SearchPage { hits: SearchHit[]; cursor?: string }

export interface RemoteFile {
  site: SiteId
  /** Stable id for this file, unique within the site. */
  key: string
  url: string
  filename: string
  label: string
  size: number
  sha256?: string
  unsafeFormat: boolean
  /** The site's own claim, used when we can't look inside. */
  declaredKind: ModelKind
  baseModel?: string
  family?: FamilyId
  triggerWords: string[]
  title: string
  pageUrl: string
  previewUrl?: string
  scanWarning?: string
}

export interface ModelDetails {
  hit: SearchHit
  description: string
  images: string[]
  files: RemoteFile[]
}

export interface Inspection { info?: ModelInfo; familyLabel?: string; supported: boolean; problem?: string; helpers: HelperInfo[] }

export type DownloadStatus = 'queued' | 'downloading' | 'checking' | 'paused' | 'done' | 'error'

export interface DownloadItem {
  id: string
  file: RemoteFile
  status: DownloadStatus
  received: number
  total: number
  speed: number
  error?: string
  /** Set when signing in to the site would fix the error. */
  needsToken?: SiteId
  /** Downloaded because another model needs it. */
  helperFor?: string
  /** Something is waiting for it right now, so it doesn't queue behind big models. */
  urgent?: boolean
}

export interface StarterPick {
  id: string
  title: string
  blurb: string
  media: Media
  minVramGb: number
  totalSize: number
  installed: boolean
  installing: boolean
  recommended: boolean
}

export type GpuVendor = 'nvidia' | 'nvidia-legacy' | 'amd' | 'intel' | 'cpu'

export interface Hardware { vendor: GpuVendor; gpuName?: string; vramGb?: number; ramGb: number }

export interface Settings {
  dataDir: string
  extraModelDirs: string[]
  /** 'auto' follows what we detect. */
  gpu: 'auto' | GpuVendor
  showMature: boolean
  embedSettings: boolean
  /** Passed to ComfyUI as they are, for people who know what they want. */
  engineOptions: string
  /** Look for a new version of this app at start-up and once a day. */
  checkForUpdates: boolean
}

export type UpdateState =
  | { phase: 'idle' | 'checking' | 'current' }
  /** Not installed in a way that can replace itself, such as when run from source. */
  | { phase: 'unsupported' }
  | { phase: 'available' | 'ready'; version: string }
  | { phase: 'downloading'; version: string; progress: number }
  | { phase: 'error'; version?: string; error: string }
export interface SettingsView extends Settings { hasCivitaiToken: boolean; hasHuggingfaceToken: boolean; encryptedTokens: boolean }

export interface InstallProgress { step: number; steps: number; label: string; detail: string }

export type EngineState =
  | { phase: 'not-installed' }
  | { phase: 'installing'; progress: InstallProgress }
  | { phase: 'install-failed'; error: string }
  | { phase: 'stopped' }
  | { phase: 'starting' }
  | { phase: 'ready'; url: string; device: string }
  | { phase: 'crashed'; error: string }

export interface GenRequest {
  modelId: string
  prompt: string
  negative: string
  width: number
  height: number
  count: number
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  seed: number
  loras: { id: string; strength: number }[]
  startImage?: string
  /** 'remix' repaints the start image, 'edit' follows an instruction about it. */
  imageMode?: 'remix' | 'edit'
  /** How far a remix may drift from the start image, 0..1. */
  strength?: number
  seconds?: number
}

/** Things that can be done to a finished picture. */
export type Tool = { kind: 'upscale'; scale: 2 | 4 } | { kind: 'faces'; strength: number }

export interface Job {
  id: string
  request: GenRequest
  tool?: Tool
  /** The picture a tool works on. */
  source?: { id: string; url: string }
  modelTitle: string
  media: Media
  status: 'waiting' | 'running' | 'done' | 'error' | 'cancelled'
  progress: number
  stage: string
  preview?: string
  error?: string
  errorDetail?: string
  results: GalleryItem[]
}

export interface GalleryItem {
  id: string
  url: string
  path: string
  media: Media
  createdAt: number
  modelTitle: string
  request: GenRequest
  /** Set when a tool changed it, so it is no longer the size that was asked for. */
  width?: number
  height?: number
  tools?: Tool[]
}

export interface AppState {
  platform: string
  version: string
  settings: SettingsView
  hardware: Hardware
  engine: EngineState
  downloads: DownloadItem[]
  jobs: Job[]
  update: UpdateState
}

/** Everything the window can ask the app to do. */
export interface Api {
  getState(): AppState
  updateSettings(patch: Partial<Settings>): void
  setToken(site: SiteId, token: string): void
  chooseFolder(title: string): string | null
  chooseImage(): { name: string; url: string } | null
  importImage(name: string, data: Uint8Array): { name: string; url: string }
  useAsStartImage(galleryId: string): { name: string; url: string }

  installEngine(): void
  cancelInstall(): void
  restartEngine(): void
  engineLog(): string
  openAdvanced(): void

  search(query: SearchQuery): SearchPage
  details(hit: SearchHit): ModelDetails
  inspect(file: RemoteFile): Inspection
  download(file: RemoteFile): void
  pauseDownload(id: string): void
  resumeDownload(id: string): void
  removeDownload(id: string): void
  starters(): StarterPick[]
  installStarter(id: string): void

  models(): LibraryModel[]
  installHelpers(modelId: string): void
  setFamily(modelId: string, family: FamilyId | null): void
  deleteModel(modelId: string): void
  importModel(): void

  generate(request: GenRequest): void
  improve(galleryId: string, tool: Tool): void
  cancelJob(id: string): void
  gallery(): GalleryItem[]
  deleteGalleryItem(id: string): void

  checkForUpdate(): void
  downloadUpdate(): void
  /** Closes the app, installs the downloaded version and opens it again. */
  installUpdate(): void

  openExternal(url: string): void
  showInFolder(what: { gallery: string } | { model: string } | 'data'): void
}

export type ApiName = keyof Api
export type AsyncApi = { [K in ApiName]: (...args: Parameters<Api[K]>) => Promise<ReturnType<Api[K]>> }

export interface AppEvents {
  engine: EngineState
  downloads: DownloadItem[]
  jobs: Job[]
  models: null
  gallery: null
  settings: SettingsView
  update: UpdateState
}
