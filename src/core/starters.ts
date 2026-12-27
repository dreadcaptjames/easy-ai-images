import type { Media } from '../shared/types'

/** Hand-picked models that work without any tinkering. Helper files are added automatically. */
export interface Starter { id: string; title: string; blurb: string; media: Media; minVramGb: number; repo: string; file: string; size: number; helpers: string[] }

export const STARTERS: Starter[] = [
  {
    id: 'z-image-turbo', title: 'Z-Image Turbo', media: 'image', minVramGb: 8, helpers: ['qwen3-4b', 'vae-flux'],
    blurb: 'Lifelike photos and readable text, in a few seconds. The best place to start.',
    repo: 'Comfy-Org/z_image_turbo', file: 'split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors', size: 6201001296
  },
  {
    id: 'flux2-klein', title: 'Flux.2 Klein', media: 'image', minVramGb: 8, helpers: ['qwen3-4b', 'vae-flux2'],
    blurb: 'Fast, and it can edit your own pictures: "make the car red", "add snow".',
    repo: 'Comfy-Org/vae-text-encorder-for-flux-klein-4b', file: 'split_files/diffusion_models/flux-2-klein-4b.safetensors', size: 7751105712
  },
  {
    id: 'sdxl', title: 'SDXL', media: 'image', minVramGb: 6, helpers: [],
    blurb: 'The classic. Thousands of styles and add-ons on Civitai are made for it.',
    repo: 'stabilityai/stable-diffusion-xl-base-1.0', file: 'sd_xl_base_1.0.safetensors', size: 6938078334
  },
  {
    id: 'sd15', title: 'Stable Diffusion 1.5', media: 'image', minVramGb: 0, helpers: [],
    blurb: 'Small and old, but it runs on almost anything, even without a graphics card.',
    repo: 'Comfy-Org/stable-diffusion-v1-5-archive', file: 'v1-5-pruned-emaonly-fp16.safetensors', size: 2132696762
  },
  {
    id: 'wan21-small', title: 'Wan 2.1 Small', media: 'video', minVramGb: 6, helpers: ['umt5', 'vae-wan21'],
    blurb: 'Short video clips from a description, on modest graphics cards.',
    repo: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged', file: 'split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors', size: 2838303560
  },
  {
    id: 'wan22-5b', title: 'Wan 2.2', media: 'video', minVramGb: 10, helpers: ['umt5', 'vae-wan22'],
    blurb: 'Sharper video, from a description or from a picture you give it.',
    repo: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged', file: 'split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors', size: 9999658848
  }
]
