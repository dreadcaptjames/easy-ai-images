import type { FamilyId, ModelDetails, ModelKind, RemoteFile, SearchHit, SearchPage, SearchQuery } from '../../shared/types'
import type { Helper } from '../families'
import { safeFilename, type Fetch } from '../util'

const SITE = 'https://huggingface.co'

interface RepoFile { rfilename: string; size?: number; lfs?: { sha256?: string; size?: number } }
interface Repo {
  id: string; author?: string; downloads?: number; likes?: number; tags?: string[]; gated?: false | string
  pipeline_tag?: string; siblings?: RepoFile[]; cardData?: { thumbnail?: string; instance_prompt?: string; base_model?: string | string[] }
}

export const hfFileUrl = (repo: string, path: string) => `${SITE}/${repo}/resolve/main/${path.split('/').map(encodeURIComponent).join('/')}`

/** Words that find a family's models; the site has no filter for it. */
const FAMILY_WORDS: Record<FamilyId, string> = {
  sd15: 'stable-diffusion-v1-5', sd2: 'stable-diffusion-2', sdxl: 'sdxl', sd3: 'stable-diffusion-3.5', flux1: 'flux.1', flux2: 'flux.2', chroma: 'chroma',
  zimage: 'z-image', krea2: 'krea-2', qwen: 'qwen-image', wan21: 'wan2.1', 'wan22-5b': 'wan2.2', 'wan22-14b': 'wan2.2'
}

/**
 * Most repos hold a model cut into pieces for the diffusers library. Only single files work here,
 * so leave out anything that is plainly one piece of a set.
 */
export function isSingleFile(path: string): boolean {
  if (!/\.safetensors$/i.test(path)) return false
  if (/-\d{5}-of-\d{5}/.test(path)) return false
  if (/(^|\/)(diffusion_pytorch_model|model|pytorch_model)(\.[a-z0-9_]+)?\.safetensors$/i.test(path)) return false
  return !/(^|\/)(text_encoder(_\d)?|unet|transformer(_\d)?|safety_checker|image_encoder|tokenizer(_\d)?|optimizer|checkpoint-\d+)\//i.test(path)
}

export function kindFromPath(path: string, tags: string[] = []): ModelKind {
  const text = path.toLowerCase()
  if (/lora/.test(text)) return 'lora'
  if (/controlnet|control_net/.test(text)) return 'controlnet'
  if (/text_encoder|clip_[lg]|t5xxl|umt5/.test(text)) return 'text_encoder'
  if (/clip_vision/.test(text)) return 'clip_vision'
  if (/(^|[/_-])vae/.test(text) || /(^|\/)ae\.safetensors$/.test(text)) return 'vae'
  if (/diffusion_models?\/|unet/.test(text)) return 'diffusion_model'
  return tags.includes('lora') ? 'lora' : 'checkpoint'
}

const MAIN_KINDS: ModelKind[] = ['checkpoint', 'diffusion_model']

export async function searchHuggingFace(fetch: Fetch, query: SearchQuery, token: string, signal?: AbortSignal): Promise<SearchPage> {
  let url: string
  if (query.cursor) {
    if (!query.cursor.startsWith(`${SITE}/api/models?`)) throw new Error('Bad page link')
    url = query.cursor
  } else {
    const params = new URLSearchParams({ limit: '60', full: 'true', sort: query.sort === 'newest' ? 'createdAt' : 'downloads', direction: '-1' })
    const words = [query.text.trim(), query.family && FAMILY_WORDS[query.family]].filter(Boolean).join(' ')
    if (words) params.set('search', words)
    params.append('filter', 'safetensors')
    if (query.type === 'lora') params.append('filter', 'lora')
    // With no words at all, keep the list to picture models instead of every language model on the site.
    else if (!words) params.append('filter', 'text-to-image')
    url = `${SITE}/api/models?${params}`
  }
  const response = await fetch(url, { headers: auth(token), signal })
  if (!response.ok) throw new Error(`Hugging Face answered with an error (HTTP ${response.status}).`)
  const repos = (await response.json()) as Repo[]
  const wantLora = query.type === 'lora'
  const hits = repos
    .filter((repo) => !/text-generation|speech|audio|translation|classification|embedding|sentence|detection|3d/.test(repo.pipeline_tag ?? ''))
    .filter((repo) => (repo.siblings ?? []).some((f) => {
      if (!isSingleFile(f.rfilename)) return wantLora && /pytorch_lora_weights\.safetensors$/.test(f.rfilename)
      const kind = kindFromPath(f.rfilename, repo.tags)
      return wantLora ? kind === 'lora' : MAIN_KINDS.includes(kind)
    }))
    .map(toHit)
  const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1]
  return { hits, cursor: next }
}

function toHit(repo: Repo): SearchHit {
  const picture = (repo.siblings ?? []).find((f) => /\.(png|jpe?g|webp)$/i.test(f.rfilename))
  return {
    site: 'huggingface', id: repo.id, title: repo.id.split('/').pop()!, author: repo.author ?? repo.id.split('/')[0],
    downloads: repo.downloads, likes: repo.likes, pageUrl: `${SITE}/${repo.id}`, gated: Boolean(repo.gated),
    mature: repo.tags?.includes('not-for-all-audiences'),
    previewUrl: picture && hfFileUrl(repo.id, picture.rfilename)
  }
}

export async function huggingFaceDetails(fetch: Fetch, hit: SearchHit, token: string, signal?: AbortSignal): Promise<ModelDetails> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(hit.id)) throw new Error('Bad model name')
  const response = await fetch(`${SITE}/api/models/${hit.id}?blobs=true`, { headers: auth(token), signal })
  if (!response.ok) throw new Error(`Hugging Face answered with an error (HTTP ${response.status}).`)
  const repo = (await response.json()) as Repo
  const files = (repo.siblings ?? [])
    .filter((f) => isSingleFile(f.rfilename))
    .map((f): RemoteFile => {
      const base = f.rfilename.split('/').pop()!
      // Many add-ons are all called pytorch_lora_weights; name them after their page instead.
      const filename = /^pytorch_lora_weights/i.test(base) ? `${hit.title}.safetensors` : base
      return {
        site: 'huggingface', key: `${repo.id}/${f.rfilename}`, url: hfFileUrl(repo.id, f.rfilename), filename: safeFilename(filename),
        label: f.rfilename, size: f.lfs?.size ?? f.size ?? 0, sha256: f.lfs?.sha256, unsafeFormat: false,
        declaredKind: kindFromPath(f.rfilename, repo.tags), triggerWords: repo.cardData?.instance_prompt ? [repo.cardData.instance_prompt] : [],
        title: hit.title, pageUrl: hit.pageUrl, previewUrl: hit.previewUrl
      }
    })
    .sort((a, b) => rank(a) - rank(b) || a.size - b.size)
  const images = (repo.siblings ?? []).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.rfilename)).slice(0, 8).map((f) => hfFileUrl(repo.id, f.rfilename))
  return { hit: { ...hit, gated: Boolean(repo.gated) }, description: '', images, files }
}

const rank = (file: RemoteFile) => (MAIN_KINDS.includes(file.declaredKind) ? 0 : file.declaredKind === 'lora' ? 1 : 2)

export function helperFile(helper: Helper): RemoteFile {
  return {
    site: 'huggingface', key: `${helper.repo}/${helper.file}`, url: hfFileUrl(helper.repo, helper.file), filename: helper.file.split('/').pop()!,
    label: helper.label, size: helper.size, unsafeFormat: false, declaredKind: helper.kind, triggerWords: [], title: helper.label, pageUrl: `${SITE}/${helper.repo}`
  }
}

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {})
