import { expect, it } from 'vitest'
import { HELPERS } from '../src/core/families'
import { identify } from '../src/core/identify'
import { readRemoteHeader } from '../src/core/safetensors'
import { hfFileUrl, searchHuggingFace, huggingFaceDetails } from '../src/core/sources/huggingface'
import { STARTERS } from '../src/core/starters'

const SPLIT = 'split_files/diffusion_models'
/** Real files, and what they must be recognised as. */
const KNOWN: [repo: string, file: string, expected: string][] = [
  ['Comfy-Org/flux1-schnell', 'flux1-schnell-fp8.safetensors', 'checkpoint flux1 schnell'],
  ['Comfy-Org/flux1-dev', 'flux1-dev-fp8.safetensors', 'checkpoint flux1 dev'],
  ['Comfy-Org/flux1-dev', `${SPLIT}/flux1-fill-dev.safetensors`, 'diffusion_model flux1 special'],
  ['stabilityai/sdxl-turbo', 'sd_xl_turbo_1.0_fp16.safetensors', 'checkpoint sdxl turbo-512'],
  ['Comfy-Org/stable-diffusion-3.5-fp8', 'sd3.5_medium_incl_clips_t5xxlfp8scaled.safetensors', 'checkpoint sd3 -'],
  ['Comfy-Org/Chroma1-HD_repackaged', `${SPLIT}/Chroma1-HD-fp8mixed.safetensors`, 'diffusion_model chroma -'],
  ['Comfy-Org/Krea-2', 'diffusion_models/krea2_turbo_int8_convrot.safetensors', 'diffusion_model krea2 -'],
  ['Comfy-Org/Qwen-Image_ComfyUI', `${SPLIT}/qwen_image_2512_fp8_e4m3fn.safetensors`, 'diffusion_model qwen -'],
  ['Comfy-Org/flux2-dev', `${SPLIT}/flux2_dev_fp8mixed.safetensors`, 'diffusion_model flux2 dev'],
  ['Comfy-Org/Wan_2.1_ComfyUI_repackaged', `${SPLIT}/wan2.1_i2v_480p_14B_fp8_scaled.safetensors`, 'diffusion_model wan21 i2v'],
  ['Comfy-Org/Wan_2.1_ComfyUI_repackaged', `${SPLIT}/wan2.1_vace_1.3B_fp16.safetensors`, 'diffusion_model - special'],
  ['Comfy-Org/Wan_2.2_ComfyUI_Repackaged', `${SPLIT}/wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors`, 'diffusion_model wan22-14b t2v-low'],
  ['Comfy-Org/Wan_2.2_ComfyUI_Repackaged', `${SPLIT}/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors`, 'diffusion_model wan22-14b i2v-high'],
  ['Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors', 'lora wan21 -'],
  ['Comfy-Org/z_image_turbo', 'split_files/loras/z_image_turbo_distill_patch_lora_bf16.safetensors', 'lora zimage -'],
  ['Comfy-Org/Krea-2', 'loras/krea2_darkbrush.safetensors', 'lora krea2 -'],
  ['latent-consistency/lcm-lora-sdxl', 'pytorch_lora_weights.safetensors', 'lora sdxl -'],
  ['latent-consistency/lcm-lora-sdv1-5', 'pytorch_lora_weights.safetensors', 'lora sd15 -'],
  ['stabilityai/stable-diffusion-xl-base-1.0', 'sd_xl_offset_example-lora_1.0.safetensors', 'lora sdxl -'],
  ['Comfy-Org/flux1-dev', 'split_files/loras/flux1-depth-dev-lora.safetensors', 'lora flux1 -'],
  ['Comfy-Org/flux2-dev', 'split_files/loras/Flux_2-Turbo-LoRA_comfyui.safetensors', 'lora flux2 -']
]

const look = async (repo: string, file: string) => identify(await readRemoteHeader(fetch, hfFileUrl(repo, file), {}), file.split('/').pop()!)

it.each(KNOWN)('recognises %s %s', async (repo, file, expected) => {
  const info = await look(repo, file)
  expect(`${info.kind} ${info.family ?? '-'} ${info.variant ?? '-'}`).toBe(expected)
}, 60_000)

it.each(Object.values(HELPERS).map((h) => [h.id, h] as const))('helper %s exists and is what it says', async (_id, helper) => {
  const response = await fetch(hfFileUrl(helper.repo, helper.file), { headers: { Range: 'bytes=0-0' } })
  expect(Number(response.headers.get('content-range')?.split('/')[1])).toBe(helper.size)
  await response.body?.cancel()
  expect((await look(helper.repo, helper.file)).kind).toBe(helper.kind)
  expect(helper.accepts.test(helper.file.split('/').pop()!)).toBe(true)
}, 60_000)

it.each(STARTERS.map((s) => [s.id, s] as const))('starter %s is ready to use', async (_id, starter) => {
  const { helperIds, unsupportedReason, FAMILIES } = await import('../src/core/families')
  const info = await look(starter.repo, starter.file)
  expect(unsupportedReason(info)).toBeUndefined()
  expect(helperIds(info)).toEqual(starter.helpers)
  expect(FAMILIES[info.family!].media).toBe(starter.media)
}, 60_000)

it('finds usable models on Hugging Face', async () => {
  for (const query of [{ text: 'juggernaut' }, { text: '' }, { text: '', family: 'zimage' as const }, { text: 'style', type: 'lora' as const }]) {
    const page = await searchHuggingFace(fetch, { site: 'huggingface', type: 'model', sort: 'popular', ...query }, '')
    console.log(JSON.stringify(query), page.hits.length, page.hits.slice(0, 5).map((h) => h.id), Boolean(page.cursor))
    expect(page.hits.length).toBeGreaterThan(0)
  }
  const page = await searchHuggingFace(fetch, { site: 'huggingface', type: 'model', sort: 'popular', text: 'juggernaut' }, '')
  const details = await huggingFaceDetails(fetch, page.hits[0], '')
  expect(details.files[0].size).toBeGreaterThan(1e9)
  expect(details.files[0].sha256).toMatch(/^[0-9a-f]{64}$/)
}, 60_000)
