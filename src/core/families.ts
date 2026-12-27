import type { FamilyId, GenDefaults, Media, ModelInfo, ModelKind } from '../shared/types'

/** Extra files some models can't run without. The app fetches them so nobody has to know they exist. */
export interface Helper {
  id: string
  label: string
  kind: ModelKind
  repo: string
  file: string
  size: number
  /** Other builds of the same thing that do the job just as well. */
  accepts: RegExp
}

const helper = (id: string, label: string, kind: ModelKind, repo: string, file: string, size: number, accepts: RegExp): Helper => ({ id, label, kind, repo, file, size, accepts })

export const HELPERS: Record<string, Helper> = Object.fromEntries([
  helper('clip-l', 'Text reader (CLIP-L)', 'text_encoder', 'comfyanonymous/flux_text_encoders', 'clip_l.safetensors', 246144152, /^clip_l\.safetensors$/i),
  helper('clip-g', 'Text reader (CLIP-G)', 'text_encoder', 'Comfy-Org/stable-diffusion-3.5-fp8', 'text_encoders/clip_g.safetensors', 1389382176, /^clip_g\.safetensors$/i),
  helper('t5', 'Text reader (T5)', 'text_encoder', 'comfyanonymous/flux_text_encoders', 't5xxl_fp8_e4m3fn_scaled.safetensors', 5157348688, /^t5xxl.*\.safetensors$/i),
  helper('umt5', 'Text reader (UMT5)', 'text_encoder', 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 6735906897, /^umt5_xxl.*\.safetensors$/i),
  helper('qwen3-4b', 'Text reader (Qwen3 4B)', 'text_encoder', 'Comfy-Org/z_image_turbo', 'split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors', 5631994051, /^qwen_3_4b.*\.safetensors$/i),
  helper('qwen3-8b', 'Text reader (Qwen3 8B)', 'text_encoder', 'Comfy-Org/vae-text-encorder-for-flux-klein-9b', 'split_files/text_encoders/qwen_3_8b_fp8mixed.safetensors', 8664848742, /^qwen_3_8b.*\.safetensors$/i),
  helper('qwen3vl-4b', 'Text reader (Qwen3-VL 4B)', 'text_encoder', 'Comfy-Org/Krea-2', 'text_encoders/qwen3vl_4b_fp8_scaled.safetensors', 5242467968, /^qwen3vl_4b.*\.safetensors$/i),
  helper('qwen25vl-7b', 'Text reader (Qwen2.5-VL 7B)', 'text_encoder', 'Comfy-Org/Qwen-Image_ComfyUI', 'split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors', 9384670680, /^qwen_2\.5_vl_7b.*\.safetensors$/i),
  helper('mistral3', 'Text reader (Mistral 3 Small)', 'text_encoder', 'Comfy-Org/flux2-dev', 'split_files/text_encoders/mistral_3_small_flux2_fp8.safetensors', 18034640095, /^mistral_3_small_flux2.*\.safetensors$/i),
  helper('clip-vision-h', 'Picture reader (CLIP Vision)', 'clip_vision', 'Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/clip_vision/clip_vision_h.safetensors', 1264219396, /^clip_vision_h\.safetensors$/i),
  helper('vae-flux', 'Image decoder (Flux)', 'vae', 'Comfy-Org/z_image_turbo', 'split_files/vae/ae.safetensors', 335304388, /^(ae|flux_vae)\.safetensors$/i),
  helper('vae-flux2', 'Image decoder (Flux 2)', 'vae', 'Comfy-Org/vae-text-encorder-for-flux-klein-4b', 'split_files/vae/flux2-vae.safetensors', 336211292, /^flux2[-_]vae\.safetensors$/i),
  helper('vae-qwen', 'Image decoder (Qwen)', 'vae', 'Comfy-Org/Qwen-Image_ComfyUI', 'split_files/vae/qwen_image_vae.safetensors', 253806246, /^qwen_image_vae\.safetensors$/i),
  helper('vae-wan21', 'Video decoder (Wan 2.1)', 'vae', 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan_2.1_vae.safetensors', 253815318, /^wan_?2\.1_vae.*\.safetensors$/i),
  helper('vae-wan22', 'Video decoder (Wan 2.2)', 'vae', 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan2.2_vae.safetensors', 1409400960, /^wan_?2\.2_vae.*\.safetensors$/i),
  helper('vae-sd', 'Image decoder (SD 1.5)', 'vae', 'stabilityai/sd-vae-ft-mse-original', 'vae-ft-mse-840000-ema-pruned.safetensors', 334641190, /^vae-ft-mse-840000.*\.safetensors$/i),
  helper('vae-sdxl', 'Image decoder (SDXL)', 'vae', 'stabilityai/sdxl-vae', 'sdxl_vae.safetensors', 334641164, /^sdxl_vae.*\.safetensors$/i),
  helper('upscaler', 'Upscaler (Real-ESRGAN)', 'upscaler', 'Comfy-Org/Real-ESRGAN_repackaged', 'RealESRGAN_x4plus.safetensors', 66857836, /^RealESRGAN_x4plus\.safetensors$/i),
  helper('face-finder', 'Face finder (MediaPipe)', 'detector', 'Comfy-Org/mediapipe', 'detection/mediapipe_face_fp32.safetensors', 5423900, /^mediapipe_face.*\.safetensors$/i)
].map((h) => [h.id, h]))

export interface Family {
  label: string
  media: Media
  /** Whether "things to avoid" has any effect at full settings. */
  negative: boolean
  defaults(info: ModelInfo): GenDefaults
  text: string[]
  vae: string
}

const image = (area: number, steps: number, cfg: number, sampler: string, scheduler: string, multiple = 16): GenDefaults => ({ area, steps, cfg, sampler, scheduler, multiple })
const MP = 1024 * 1024

export const FAMILIES: Record<FamilyId, Family> = {
  sd15: {
    label: 'Stable Diffusion 1.5', media: 'image', negative: true, text: ['clip-l'], vae: 'vae-sd',
    defaults: (m) => (m.distilled ? image(512 * 512, 8, 1.5, 'euler', 'sgm_uniform', 64) : image(512 * 512, 25, 7, 'dpmpp_2m', 'karras', 64))
  },
  sd2: {
    label: 'Stable Diffusion 2', media: 'image', negative: true, text: [], vae: 'vae-sd',
    defaults: () => image(768 * 768, 25, 7, 'dpmpp_2m', 'karras', 64)
  },
  sdxl: {
    label: 'SDXL', media: 'image', negative: true, text: ['clip-l', 'clip-g'], vae: 'vae-sdxl',
    defaults: (m) =>
      m.variant === 'turbo-512' ? image(512 * 512, 4, 1, 'euler_ancestral', 'normal', 64)
      : m.distilled ? image(MP, 8, 1.5, 'euler', 'sgm_uniform', 64)
      : image(MP, 28, 6, 'dpmpp_2m', 'karras', 64)
  },
  sd3: {
    label: 'Stable Diffusion 3.5', media: 'image', negative: true, text: ['clip-l', 'clip-g', 't5'], vae: '',
    defaults: (m) => (m.distilled ? image(MP, 4, 1, 'euler', 'sgm_uniform', 64) : image(MP, 24, 4, 'euler', 'sgm_uniform', 64))
  },
  flux1: {
    label: 'Flux.1', media: 'image', negative: false, text: ['clip-l', 't5'], vae: 'vae-flux',
    defaults: (m) => image(MP, m.variant === 'schnell' ? 4 : m.distilled ? 8 : 20, m.variant === 'schnell' ? 1 : 3.5, 'euler', 'simple')
  },
  flux2: {
    label: 'Flux.2', media: 'image', negative: true, text: ['qwen3-4b'], vae: 'vae-flux2',
    defaults: (m) => (m.variant === 'dev' ? image(MP, 20, 4, 'euler', 'simple') : m.distilled ? image(MP, 4, 1, 'euler', 'simple') : image(MP, 20, 5, 'euler', 'simple'))
  },
  chroma: {
    label: 'Chroma', media: 'image', negative: true, text: ['t5'], vae: 'vae-flux',
    defaults: (m) => (m.distilled ? image(MP, 8, 1, 'euler', 'beta') : image(MP, 26, 3.5, 'euler', 'beta'))
  },
  zimage: {
    label: 'Z-Image', media: 'image', negative: true, text: ['qwen3-4b'], vae: 'vae-flux',
    defaults: (m) => (m.distilled ? image(MP, 8, 1, 'res_multistep', 'simple') : image(MP, 25, 4, 'res_multistep', 'simple'))
  },
  krea2: {
    label: 'Krea 2', media: 'image', negative: true, text: ['qwen3vl-4b'], vae: 'vae-qwen',
    defaults: (m) => (m.distilled ? image(MP, 8, 1, 'euler', 'simple') : image(MP, 28, 4, 'euler', 'simple'))
  },
  qwen: {
    label: 'Qwen-Image', media: 'image', negative: true, text: ['qwen25vl-7b'], vae: 'vae-qwen',
    defaults: (m) => (m.distilled ? image(1328 * 1328, 8, 1, 'euler', 'simple') : image(1328 * 1328, 30, 4, 'euler', 'simple'))
  },
  wan21: {
    label: 'Wan 2.1 video', media: 'video', negative: true, text: ['umt5'], vae: 'vae-wan21',
    defaults: (m) => ({ ...(m.distilled ? image(832 * 480, 4, 1, 'euler', 'simple') : image(832 * 480, 25, 6, 'uni_pc', 'simple')), fps: 16, maxSeconds: 5 })
  },
  'wan22-5b': {
    label: 'Wan 2.2 video (5B)', media: 'video', negative: true, text: ['umt5'], vae: 'vae-wan22',
    defaults: (m) => ({ ...(m.distilled ? image(1280 * 704, 4, 1, 'euler', 'simple', 32) : image(1280 * 704, 20, 5, 'uni_pc', 'simple', 32)), fps: 24, maxSeconds: 5 })
  },
  'wan22-14b': {
    label: 'Wan 2.2 video (14B)', media: 'video', negative: true, text: ['umt5'], vae: 'vae-wan21',
    defaults: (m) => ({ ...(m.distilled ? image(832 * 480, 4, 1, 'euler', 'simple') : image(832 * 480, 20, 3.5, 'euler', 'simple')), fps: 16, maxSeconds: 5 })
  }
}

export function helperIds(info: ModelInfo): string[] {
  if (!info.family) return []
  const family = FAMILIES[info.family]
  const text = info.family === 'flux2' ? [{ '9b': 'qwen3-8b', dev: 'mistral3' }[info.variant ?? ''] ?? 'qwen3-4b'] : family.text
  return [
    ...(info.hasTextEncoder ? [] : text),
    ...(info.hasVae ? [] : [family.vae]),
    ...(info.family === 'wan21' && info.variant === 'i2v' ? ['clip-vision-h'] : [])
  ]
}

/** Undefined when we have a recipe for this model, otherwise the reason we don't. */
export function unsupportedReason(info: ModelInfo): string | undefined {
  if (info.kind !== 'checkpoint' && info.kind !== 'diffusion_model') return 'This file is not a picture or video model by itself.'
  if (!info.family) return info.variant === 'special'
    ? "Easy mode doesn't have a recipe for this kind of model yet. It still works in the advanced ComfyUI view."
    : "We couldn't tell what kind of model this is. You can choose its type under My models."
  if (info.variant === 'special') return `This is a special-purpose ${FAMILIES[info.family].label} model (for inpainting, control or similar). It still works in the advanced ComfyUI view.`
  if (info.family === 'sd2' && !info.hasTextEncoder) return 'This model file is missing its text reader.'
  if (info.family === 'sd3' && !info.hasVae) return 'This model file is missing its image decoder. Look for the "all in one" version.'
  return undefined
}

/** Add-ons only work with the model family they were made for. */
export function loraFits(lora: FamilyId | undefined, model: FamilyId | undefined): boolean {
  if (!lora) return true
  const group = (id?: FamilyId) => (id === 'wan22-14b' ? 'wan21' : id)
  return group(lora) === group(model)
}

export const FOLDERS: Record<ModelKind, string> = {
  checkpoint: 'checkpoints', diffusion_model: 'diffusion_models', lora: 'loras', vae: 'vae', text_encoder: 'text_encoders',
  clip_vision: 'clip_vision', embedding: 'embeddings', controlnet: 'controlnet', upscaler: 'upscale_models', detector: 'detection', unknown: 'other'
}
