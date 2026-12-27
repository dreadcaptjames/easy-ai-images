import type { FamilyId, ModelDetails, ModelKind, RemoteFile, SearchHit, SearchPage, SearchQuery } from '../../shared/types'
import { familyFromLabel } from '../identify'
import { plainText, safeFilename, type Fetch } from '../util'

const SITE = 'https://civitai.com'

interface Image { url: string; nsfwLevel?: number | string; nsfw?: boolean | string; type?: string }
interface File {
  id?: number; name: string; sizeKB?: number; type?: string; primary?: boolean; downloadUrl?: string
  metadata?: { format?: string; fp?: string; size?: string }
  hashes?: { SHA256?: string }; pickleScanResult?: string; virusScanResult?: string
}
interface Version { id: number; name: string; baseModel?: string; trainedWords?: string[]; files?: File[]; images?: Image[]; availability?: string }
interface Model {
  id: number; name: string; type: string; nsfw?: boolean; description?: string | null; creator?: { username?: string }
  stats?: { downloadCount?: number; thumbsUpCount?: number }; modelVersions?: Version[]
}

/** The site's own labels for each family; https://civitai.com/api/v1/enums lists them all. */
export const BASE_MODELS: Record<FamilyId, string[]> = {
  sd15: ['SD 1.4', 'SD 1.5', 'SD 1.5 LCM', 'SD 1.5 Hyper'], sd2: ['SD 2.0', 'SD 2.0 768', 'SD 2.1', 'SD 2.1 768'],
  sdxl: ['SDXL 1.0', 'SDXL 1.0 LCM', 'SDXL Lightning', 'SDXL Hyper', 'SDXL Turbo', 'Pony', 'Illustrious', 'NoobAI'],
  sd3: ['SD 3.5', 'SD 3.5 Large', 'SD 3.5 Large Turbo', 'SD 3.5 Medium'], flux1: ['Flux.1 D', 'Flux.1 S', 'Flux.1 Krea', 'Flux.1 Kontext'],
  flux2: ['Flux.2 D', 'Flux.2 Klein 4B', 'Flux.2 Klein 4B-base', 'Flux.2 Klein 9B', 'Flux.2 Klein 9B-base'], chroma: ['Chroma'], zimage: ['ZImageTurbo', 'ZImageBase'],
  krea2: ['Krea 2', 'Krea 2 Turbo'], qwen: ['Qwen'], wan21: ['Wan Video 1.3B t2v', 'Wan Video 14B t2v', 'Wan Video 14B i2v 480p', 'Wan Video 14B i2v 720p'],
  'wan22-5b': ['Wan Video 2.2 TI2V-5B'], 'wan22-14b': ['Wan Video 2.2 T2V-A14B', 'Wan Video 2.2 I2V-A14B']
}

const KINDS: Record<string, ModelKind> = {
  Checkpoint: 'checkpoint', LORA: 'lora', LoCon: 'lora', DoRA: 'lora', TextualInversion: 'embedding', VAE: 'vae', Controlnet: 'controlnet', Upscaler: 'upscaler',
  UNet: 'diffusion_model', TextEncoder: 'text_encoder', CLIP: 'text_encoder', CLIPVision: 'clip_vision'
}

/** Picture ratings are bit flags: 1 PG, 2 PG-13, 4 R, 8 X, 16 XXX. Older answers use words. */
function isMature(image: Image): boolean {
  if (typeof image.nsfwLevel === 'number') return image.nsfwLevel > 2
  const word = String(image.nsfwLevel ?? image.nsfw ?? 'None')
  return !['None', 'Soft', 'false'].includes(word)
}

export async function searchCivitai(fetch: Fetch, query: SearchQuery, token: string, showMature: boolean, signal?: AbortSignal): Promise<SearchPage> {
  const params = new URLSearchParams({ limit: '30', sort: query.sort === 'newest' ? 'Newest' : 'Most Downloaded', period: 'AllTime', nsfw: String(showMature) })
  if (query.text.trim()) params.set('query', query.text.trim())
  for (const type of query.type === 'lora' ? ['LORA', 'LoCon', 'DoRA'] : ['Checkpoint', 'UNet']) params.append('types', type)
  if (query.family) for (const base of BASE_MODELS[query.family]) params.append('baseModels', base)
  if (query.cursor) params.set('cursor', query.cursor)

  const body = (await getJson(fetch, `${SITE}/api/v1/models?${params}`, token, signal)) as { items?: Model[]; metadata?: { nextCursor?: string | number } }
  const hits = (body.items ?? [])
    .filter((model) => model.modelVersions?.some((version) => version.files?.length))
    .filter((model) => showMature || !model.nsfw)
    .map((model) => toHit(model, showMature))
  const next = body.metadata?.nextCursor
  return { hits, cursor: next === undefined || next === null ? undefined : String(next) }
}

function toHit(model: Model, showMature: boolean): SearchHit {
  const version = model.modelVersions?.[0]
  const image = version?.images?.find((i) => showMature || !isMature(i))
  return {
    site: 'civitai', id: String(model.id), title: model.name, author: model.creator?.username, downloads: model.stats?.downloadCount, likes: model.stats?.thumbsUpCount,
    baseModel: version?.baseModel, previewUrl: image && sized(image), previewIsVideo: image?.type === 'video', pageUrl: `${SITE}/models/${model.id}`, mature: model.nsfw
  }
}

export async function civitaiDetails(fetch: Fetch, hit: SearchHit, token: string, showMature: boolean, signal?: AbortSignal): Promise<ModelDetails> {
  if (!/^\d+$/.test(hit.id)) throw new Error('Bad model number')
  const model = (await getJson(fetch, `${SITE}/api/v1/models/${hit.id}`, token, signal)) as Model
  const still = (version?: Version) => (version?.images ?? []).filter((i) => i.type !== 'video' && (showMature || !isMature(i))).map(sized)
  const files = (model.modelVersions ?? []).flatMap((version) =>
    (version.files ?? [])
      .filter((file) => file.downloadUrl?.startsWith(`${SITE}/`) && !/training data|config|workflow|archive/i.test(file.type ?? '') && /\.(safetensors|ckpt|pt|pth|bin)$/i.test(file.name))
      .map((file): RemoteFile => {
        const scans = [file.pickleScanResult, file.virusScanResult]
        const details = [version.name, file.metadata?.size, file.metadata?.fp].filter(Boolean).join(' · ')
        return {
          site: 'civitai', key: `${version.id}/${file.id ?? file.name}`, url: file.downloadUrl!, filename: safeFilename(file.name), label: details,
          size: Math.round((file.sizeKB ?? 0) * 1024), sha256: file.hashes?.SHA256?.toLowerCase(), unsafeFormat: !/\.safetensors$/i.test(file.name),
          declaredKind: file.type === 'VAE' ? 'vae' : file.type === 'Text Encoder' ? 'text_encoder' : KINDS[model.type] ?? 'unknown',
          baseModel: version.baseModel, family: familyFromLabel(version.baseModel),
          triggerWords: (version.trainedWords ?? []).map((word) => word.trim().replace(/,$/, '')).filter(Boolean), title: model.name, pageUrl: `${SITE}/models/${model.id}?modelVersionId=${version.id}`,
          previewUrl: still(version)[0] ?? still(model.modelVersions?.[0])[0],
          scanWarning: scans.includes('Danger') ? 'Civitai flagged this file as dangerous.' : undefined
        }
      })
  )
  return { hit, description: plainText(model.description ?? '').slice(0, 4000), images: (model.modelVersions ?? []).flatMap(still).slice(0, 8), files }
}

/** Asks for a reasonably small copy; originals can be 10 MB each. */
function sized(image: Image): string {
  return image.url.replace(/\/(original=true|width=\d+)(,[^/]*)?\//, '/width=450/')
}

async function getJson(fetch: Fetch, url: string, token: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal })
  if (response.status === 401) throw new Error('Civitai did not accept your key. Check it in Settings.')
  if (response.status === 429) throw new Error('Civitai is asking us to slow down. Try again in a minute.')
  if (!response.ok) throw new Error(response.status >= 500 ? 'Civitai is having trouble right now. Try again later.' : `Civitai answered with an error (HTTP ${response.status}).`)
  return response.json()
}
